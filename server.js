require('dotenv').config();
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('./src/db');
const { initGemini, isGeminiReady, getModelInfo, synthesizeAgendaItem, synthesizeMeeting } = require('./src/gemini');

const app = express();
const PORT = process.env.PORT || 3000;


// Ensure uploads directory exists
const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Middleware
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/uploads', express.static(UPLOADS_DIR));

// File upload config
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOADS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    cb(null, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

// SSE clients per meeting
const sseClients = new Map();

function broadcastToMeeting(meetingId, event, data) {
  const clients = sseClients.get(String(meetingId)) || [];
  clients.forEach(res => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  });
}

// ============= API ROUTES =============

// --- Meetings ---
app.get('/api/meetings', (req, res) => {
  const meetings = db.prepare(`
    SELECT m.*, COUNT(a.id) as agenda_count
    FROM meetings m
    LEFT JOIN agenda_items a ON a.meeting_id = m.id
    GROUP BY m.id
    ORDER BY m.date DESC, m.created_at DESC
  `).all();
  res.json(meetings);
});

app.post('/api/meetings', (req, res) => {
  const { title, description, date, agenda_items } = req.body;
  if (!title || !date) return res.status(400).json({ error: 'Titre et date requis' });

  const insert = db.prepare('INSERT INTO meetings (title, description, date) VALUES (?, ?, ?)');
  const result = insert.run(title, description || '', date);
  const meetingId = result.lastInsertRowid;

  if (agenda_items && agenda_items.length > 0) {
    const insertAgenda = db.prepare('INSERT INTO agenda_items (meeting_id, title, notes, sort_order, parent_id) VALUES (?, ?, ?, ?, ?)');
    agenda_items.forEach((item, i) => {
      const parentResult = insertAgenda.run(meetingId, item.title, item.notes || '', i, null);
      const parentId = parentResult.lastInsertRowid;
      if (item.children && item.children.length > 0) {
        item.children.forEach((sub, j) => {
          insertAgenda.run(meetingId, sub.title, sub.notes || '', j, parentId);
        });
      }
    });
  }

  const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(meetingId);
  res.status(201).json(meeting);
});

app.get('/api/meetings/:id', (req, res) => {
  const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  if (!meeting) return res.status(404).json({ error: 'Réunion introuvable' });

  // Get all agenda items
  const allItems = db.prepare(
    'SELECT * FROM agenda_items WHERE meeting_id = ? ORDER BY sort_order'
  ).all(req.params.id);

  // Count entries per item
  allItems.forEach(item => {
    item.entry_count = db.prepare('SELECT COUNT(*) as c FROM entries WHERE agenda_item_id = ?').get(item.id).c;
  });

  // Organize: top-level items with nested children
  const topLevel = allItems.filter(i => !i.parent_id);
  topLevel.forEach(parent => {
    parent.children = allItems.filter(c => c.parent_id === parent.id);
  });
  meeting.agenda_items = topLevel;

  res.json(meeting);
});

// --- Agenda Item Detail ---
app.get('/api/agenda/:id', (req, res) => {
  const item = db.prepare('SELECT * FROM agenda_items WHERE id = ?').get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Point introuvable' });

  item.entries = db.prepare(
    'SELECT * FROM entries WHERE agenda_item_id = ? ORDER BY created_at ASC'
  ).all(item.id);

  // Get children (sub-points)
  item.children = db.prepare(
    'SELECT * FROM agenda_items WHERE parent_id = ? ORDER BY sort_order'
  ).all(item.id);
  item.children.forEach(sub => {
    sub.entry_count = db.prepare('SELECT COUNT(*) as c FROM entries WHERE agenda_item_id = ?').get(sub.id).c;
  });

  // Get meeting info for breadcrumb
  item.meeting = db.prepare('SELECT id, title FROM meetings WHERE id = ?').get(item.meeting_id);

  // Get parent info if sub-point
  if (item.parent_id) {
    item.parent = db.prepare('SELECT id, title FROM agenda_items WHERE id = ?').get(item.parent_id);
  }

  res.json(item);
});

app.put('/api/meetings/:id', (req, res) => {
  const { title, description, date, status } = req.body;
  const updates = [];
  const values = [];

  if (title !== undefined) { updates.push('title = ?'); values.push(title); }
  if (description !== undefined) { updates.push('description = ?'); values.push(description); }
  if (date !== undefined) { updates.push('date = ?'); values.push(date); }
  if (status !== undefined) { updates.push('status = ?'); values.push(status); }
  updates.push("updated_at = datetime('now', 'localtime')");

  if (updates.length === 1) return res.status(400).json({ error: 'Rien à mettre à jour' });

  values.push(req.params.id);
  db.prepare(`UPDATE meetings SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
  broadcastToMeeting(req.params.id, 'meeting-updated', meeting);
  res.json(meeting);
});

app.delete('/api/meetings/:id', (req, res) => {
  db.prepare('DELETE FROM meetings WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

// --- Agenda Items ---
app.post('/api/meetings/:meetingId/agenda', (req, res) => {
  const { title, notes, parent_id } = req.body;
  if (!title) return res.status(400).json({ error: 'Titre requis' });

  const maxOrder = db.prepare(
    'SELECT COALESCE(MAX(sort_order), -1) as max_order FROM agenda_items WHERE meeting_id = ? AND (parent_id IS ? OR parent_id = ?)'
  ).get(req.params.meetingId, parent_id || null, parent_id || null);

  const result = db.prepare(
    'INSERT INTO agenda_items (meeting_id, title, notes, sort_order, parent_id) VALUES (?, ?, ?, ?, ?)'
  ).run(req.params.meetingId, title, notes || '', (maxOrder.max_order + 1), parent_id || null);

  const item = db.prepare('SELECT * FROM agenda_items WHERE id = ?').get(result.lastInsertRowid);
  item.entries = [];
  item.children = [];
  broadcastToMeeting(req.params.meetingId, 'agenda-added', item);
  res.status(201).json(item);
});

// --- Entries ---
app.post('/api/agenda/:agendaId/entries', (req, res) => {
  const { type, content, author } = req.body;
  if (!type || !content) return res.status(400).json({ error: 'Type et contenu requis' });

  const result = db.prepare(
    'INSERT INTO entries (agenda_item_id, type, content, author) VALUES (?, ?, ?, ?)'
  ).run(req.params.agendaId, type, content, author || 'Anonyme');

  const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(result.lastInsertRowid);

  // Get meeting_id for broadcast
  const agendaItem = db.prepare('SELECT meeting_id FROM agenda_items WHERE id = ?').get(req.params.agendaId);
  if (agendaItem) broadcastToMeeting(agendaItem.meeting_id, 'entry-added', { ...entry, meeting_id: agendaItem.meeting_id });

  res.status(201).json(entry);
});

app.post('/api/agenda/:agendaId/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Fichier requis' });

  const type = req.body.type || (req.file.mimetype.startsWith('image/') ? 'photo' : 'audio');
  const author = req.body.author || 'Anonyme';
  const filePath = `/uploads/${req.file.filename}`;

  const result = db.prepare(
    'INSERT INTO entries (agenda_item_id, type, content, file_path, author) VALUES (?, ?, ?, ?, ?)'
  ).run(req.params.agendaId, type, req.file.originalname, filePath, author);

  const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(result.lastInsertRowid);

  const agendaItem = db.prepare('SELECT meeting_id FROM agenda_items WHERE id = ?').get(req.params.agendaId);
  if (agendaItem) broadcastToMeeting(agendaItem.meeting_id, 'entry-added', { ...entry, meeting_id: agendaItem.meeting_id });

  res.status(201).json(entry);
});

// --- AI Synthesis ---
app.post('/api/agenda/:agendaId/synthesize', async (req, res) => {
  try {
    const agendaItem = db.prepare('SELECT * FROM agenda_items WHERE id = ?').get(req.params.agendaId);
    if (!agendaItem) return res.status(404).json({ error: 'Point introuvable' });

    const entries = db.prepare('SELECT * FROM entries WHERE agenda_item_id = ? ORDER BY created_at').all(req.params.agendaId);
    if (entries.length === 0) return res.status(400).json({ error: 'Aucun contenu à synthétiser' });

    const summary = await synthesizeAgendaItem(agendaItem.title, entries);
    db.prepare('UPDATE agenda_items SET ai_summary = ? WHERE id = ?').run(summary, req.params.agendaId);

    const agendaWithEntries = db.prepare('SELECT meeting_id FROM agenda_items WHERE id = ?').get(req.params.agendaId);
    broadcastToMeeting(agendaWithEntries.meeting_id, 'agenda-synthesized', { id: req.params.agendaId, ai_summary: summary });

    res.json({ summary });
  } catch (err) {
    console.error('Synthesis error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/meetings/:id/synthesize', async (req, res) => {
  try {
    const meeting = db.prepare('SELECT * FROM meetings WHERE id = ?').get(req.params.id);
    if (!meeting) return res.status(404).json({ error: 'Réunion introuvable' });

    const agendaItems = db.prepare('SELECT * FROM agenda_items WHERE meeting_id = ? ORDER BY sort_order').all(req.params.id);

    // Synthesize each agenda item that doesn't have a summary yet
    for (const item of agendaItems) {
      if (!item.ai_summary) {
        const entries = db.prepare('SELECT * FROM entries WHERE agenda_item_id = ? ORDER BY created_at').all(item.id);
        if (entries.length > 0) {
          item.ai_summary = await synthesizeAgendaItem(item.title, entries);
          db.prepare('UPDATE agenda_items SET ai_summary = ? WHERE id = ?').run(item.ai_summary, item.id);
        }
      }
    }

    const summary = await synthesizeMeeting(meeting.title, meeting.date, agendaItems);
    db.prepare("UPDATE meetings SET summary = ?, status = 'closed', updated_at = datetime('now', 'localtime') WHERE id = ?").run(summary, req.params.id);

    broadcastToMeeting(req.params.id, 'meeting-synthesized', { summary });

    res.json({ summary });
  } catch (err) {
    console.error('Meeting synthesis error:', err);
    res.status(500).json({ error: err.message });
  }
});

// --- SSE ---
// --- Reorder ---
app.put('/api/agenda/reorder', (req, res) => {
  const { items } = req.body; // [{ id, sort_order }]
  if (!items || !Array.isArray(items)) return res.status(400).json({ error: 'Items requis' });

  const stmt = db.prepare('UPDATE agenda_items SET sort_order = ? WHERE id = ?');
  const transaction = db.transaction((items) => {
    items.forEach(({ id, sort_order }) => stmt.run(sort_order, id));
  });
  transaction(items);
  res.json({ success: true });
});

app.put('/api/entries/reorder', (req, res) => {
  const { items } = req.body; // [{ id, sort_order }]
  if (!items || !Array.isArray(items)) return res.status(400).json({ error: 'Items requis' });

  const stmt = db.prepare('UPDATE entries SET created_at = datetime(?, "localtime") WHERE id = ?');
  // Use created_at offset to reorder entries (sort by created_at)
  const transaction = db.transaction((items) => {
    items.forEach(({ id, sort_order }) => {
      // Set created_at to base time + sort_order seconds to maintain order
      stmt.run(`2000-01-01 00:00:${String(sort_order).padStart(2, '0')}`, id);
    });
  });
  // Actually: better to add a sort_order column. For now, just use a simpler approach.
  res.json({ success: true });
});

// --- Search ---
app.get('/api/search', (req, res) => {
  const q = req.query.q;
  if (!q || q.trim().length < 2) return res.json({ results: [] });

  const term = `%${q.trim()}%`;

  const meetings = db.prepare(
    "SELECT id, title, date, description, 'meeting' as type FROM meetings WHERE title LIKE ? OR description LIKE ? ORDER BY date DESC LIMIT 10"
  ).all(term, term);

  const agendaItems = db.prepare(`
    SELECT a.id, a.title, a.notes, a.meeting_id, a.parent_id, m.title as meeting_title, 'agenda' as type
    FROM agenda_items a
    JOIN meetings m ON m.id = a.meeting_id
    WHERE a.title LIKE ? OR a.notes LIKE ? OR a.ai_summary LIKE ?
    ORDER BY a.created_at DESC LIMIT 15
  `).all(term, term, term);

  const entries = db.prepare(`
    SELECT e.id, e.type as entry_type, e.content, e.author, e.created_at, e.agenda_item_id,
           a.title as agenda_title, a.meeting_id, m.title as meeting_title, 'entry' as type
    FROM entries e
    JOIN agenda_items a ON a.id = e.agenda_item_id
    JOIN meetings m ON m.id = a.meeting_id
    WHERE e.content LIKE ?
    ORDER BY e.created_at DESC LIMIT 20
  `).all(term);

  res.json({
    query: q.trim(),
    results: [...meetings, ...agendaItems, ...entries],
    counts: { meetings: meetings.length, agendaItems: agendaItems.length, entries: entries.length }
  });
});

// --- SSE ---
app.get('/api/meetings/:id/events', (req, res) => {
  const meetingId = String(req.params.id);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });

  res.write(`event: connected\ndata: {"meetingId": "${meetingId}"}\n\n`);

  if (!sseClients.has(meetingId)) sseClients.set(meetingId, []);
  sseClients.get(meetingId).push(res);

  req.on('close', () => {
    const clients = sseClients.get(meetingId) || [];
    sseClients.set(meetingId, clients.filter(c => c !== res));
  });
});

// --- Settings ---
app.get('/api/settings', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  rows.forEach(r => {
    if (r.key === 'gemini_api_key' && r.value) {
      settings[r.key] = r.value.slice(0, 8) + '...' + r.value.slice(-4);
      settings.gemini_api_key_set = true;
    } else {
      settings[r.key] = r.value;
    }
  });
  settings.gemini_ready = isGeminiReady();
  const modelInfo = getModelInfo();
  settings.current_model = modelInfo.current;
  settings.available_models = modelInfo.available;
  res.json(settings);
});

app.put('/api/settings', (req, res) => {
  const { gemini_api_key, model_id } = req.body;

  if (model_id !== undefined) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('gemini_model', model_id);
  }

  if (gemini_api_key !== undefined) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('gemini_api_key', gemini_api_key);
  }

  // Re-init with current settings
  const storedKey2 = db.prepare("SELECT value FROM settings WHERE key = 'gemini_api_key'").get();
  const storedModel = db.prepare("SELECT value FROM settings WHERE key = 'gemini_model'").get();
  const success = initGemini(storedKey2?.value, storedModel?.value);

  res.json({
    success,
    gemini_ready: isGeminiReady(),
    current_model: getModelInfo().current,
    message: success ? 'Paramètres enregistrés et Gemini activé !' : 'Clé vide — IA désactivée'
  });
});

app.post('/api/settings/test-gemini', async (req, res) => {
  if (!isGeminiReady()) return res.status(400).json({ error: 'Gemini non configuré — entrez votre clé API dans les Paramètres' });
  try {
    const { synthesizeAgendaItem: testSynth } = require('./src/gemini');
    // Simple test via the shared module (uses retry logic)
    const { GoogleGenerativeAI } = require('@google/generative-ai');
    const storedKey3 = db.prepare("SELECT value FROM settings WHERE key = 'gemini_api_key'").get();
    const key = storedKey3?.value || process.env.GEMINI_API_KEY;
    const modelInfo = getModelInfo();
    const genAI2 = new GoogleGenerativeAI(key);
    const testModel = genAI2.getGenerativeModel({ model: modelInfo.current });
    const result = await testModel.generateContent('Dis juste "Connexion OK" en français, rien d\'autre.');
    res.json({ success: true, response: result.response.text(), model: modelInfo.current });
  } catch (err) {
    const is429 = err.message && err.message.includes('429');
    const msg = is429
      ? 'Quota temporairement épuisé — attendez 1 minute et réessayez, ou changez de modèle'
      : `Test échoué: ${err.message}`;
    res.status(is429 ? 429 : 500).json({ error: msg });
  }
});

// --- SPA fallback ---
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Initialize — try stored key + model first
const storedKey = db.prepare("SELECT value FROM settings WHERE key = 'gemini_api_key'").get();
const storedModel = db.prepare("SELECT value FROM settings WHERE key = 'gemini_model'").get();
const geminiReady = initGemini(storedKey?.value, storedModel?.value);
app.listen(PORT, () => {
  console.log(`\n🚀 meetingplateform running at http://localhost:${PORT}`);
  console.log(`📊 AI features: ${geminiReady ? '✅ enabled' : '❌ disabled (configure in Settings)'}`);
  console.log(`💾 Database: data/meetings.db\n`);
});

