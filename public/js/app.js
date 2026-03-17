/* ============================================
   meetingplateform — App Logic
   ============================================ */

const app = {
  currentView: 'list',
  currentMeeting: null,
  currentAgenda: null,
  navigationStack: [],
  eventSource: null,
  mediaRecorder: null,
  audioChunks: [],
  recognition: null,
  isRecording: false,
  isListening: false,

  // ============= INIT =============
  init() {
    this.navigate('list');
    this.setupSpeechRecognition();
    document.getElementById('new-date').value = new Date().toISOString().split('T')[0];
    this.addAgendaField();
    this.addAgendaField();
    this.addAgendaField();
    this.checkGeminiStatus();

    // Close search on click outside
    document.addEventListener('click', (e) => {
      const sc = document.querySelector('.search-container');
      if (sc && !sc.contains(e.target)) {
        document.getElementById('search-results').classList.add('hidden');
      }
    });
  },

  // ============= NAVIGATION =============
  navigate(view, data) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
    this.currentView = view;
    const backBtn = document.getElementById('btn-back');

    if (view === 'list') {
      document.getElementById('view-list').classList.add('active');
      backBtn.classList.add('hidden');
      this.navigationStack = [];
      this.loadMeetings();
      this.disconnectSSE();
    } else if (view === 'meeting') {
      document.getElementById('view-meeting').classList.add('active');
      backBtn.classList.remove('hidden');
      this.navigationStack = [{ view: 'list' }];
      this.loadMeeting(data);
    } else if (view === 'agenda') {
      document.getElementById('view-agenda').classList.add('active');
      backBtn.classList.remove('hidden');
      this.loadAgendaDetail(data);
    }
  },

  goBack() {
    if (this.currentView === 'agenda' && this.currentAgenda) {
      if (this.currentAgenda.parent_id) {
        this.navigate('agenda', this.currentAgenda.parent_id);
      } else {
        this.navigate('meeting', this.currentAgenda.meeting_id);
      }
    } else {
      this.navigate('list');
    }
  },

  // ============= API =============
  async api(url, options = {}) {
    try {
      const res = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...options.headers },
        ...options
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: 'Erreur serveur' }));
        throw new Error(err.error || 'Erreur serveur');
      }
      return res.json();
    } catch (err) {
      this.toast(err.message, 'error');
      throw err;
    }
  },

  // ============= MEETINGS LIST =============
  async loadMeetings() {
    const meetings = await this.api('/api/meetings');
    const grid = document.getElementById('meetings-grid');
    const empty = document.getElementById('empty-state');

    if (meetings.length === 0) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }

    empty.classList.add('hidden');
    grid.innerHTML = meetings.map(m => `
      <div class="meeting-card" onclick="app.navigate('meeting', ${m.id})">
        <h3 class="meeting-card-title">${this.esc(m.title)}</h3>
        ${m.description ? `<p class="meeting-card-desc">${this.esc(m.description)}</p>` : ''}
        <div class="meeting-card-footer">
          <div class="meeting-card-meta">
            <span>📅 ${this.formatDate(m.date)}</span>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <span class="badge badge-${m.status}">${this.statusLabel(m.status)}</span>
            <span class="badge badge-date">${m.agenda_count} pt${m.agenda_count > 1 ? 's' : ''}</span>
          </div>
        </div>
      </div>
    `).join('');
  },

  // ============= CREATE MEETING =============
  showCreateModal() {
    document.getElementById('modal-create').classList.remove('hidden');
    document.getElementById('new-title').focus();
  },

  addAgendaField() {
    const builder = document.getElementById('agenda-builder');
    const idx = builder.children.length + 1;
    const div = document.createElement('div');
    div.className = 'agenda-field';
    div.innerHTML = `
      <input type="text" placeholder="Point ${idx}" name="agenda-point">
      <button type="button" class="btn-icon" onclick="this.parentElement.remove()" aria-label="Supprimer">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>
      </button>
    `;
    builder.appendChild(div);
    div.querySelector('input').focus();
  },

  async createMeeting(e) {
    e.preventDefault();
    const title = document.getElementById('new-title').value.trim();
    const date = document.getElementById('new-date').value;
    const description = document.getElementById('new-description').value.trim();

    const agendaInputs = document.querySelectorAll('#agenda-builder input');
    const agenda_items = Array.from(agendaInputs)
      .map(inp => inp.value.trim())
      .filter(Boolean)
      .map(title => ({ title }));

    const meeting = await this.api('/api/meetings', {
      method: 'POST',
      body: JSON.stringify({ title, date, description, agenda_items })
    });

    this.closeModals();
    this.toast('Réunion créée ! 🎉', 'success');
    this.navigate('meeting', meeting.id);

    // Reset form
    document.getElementById('form-create').reset();
    document.getElementById('new-date').value = new Date().toISOString().split('T')[0];
    document.getElementById('agenda-builder').innerHTML = '';
    this.addAgendaField();
    this.addAgendaField();
    this.addAgendaField();
  },

  // ============= MEETING DETAIL =============
  async loadMeeting(meetingId) {
    const meeting = await this.api(`/api/meetings/${meetingId}`);
    this.currentMeeting = meeting;

    document.getElementById('meeting-title').textContent = meeting.title;
    document.getElementById('meeting-date').textContent = `📅 ${this.formatDate(meeting.date)}`;

    const statusEl = document.getElementById('meeting-status');
    statusEl.textContent = this.statusLabel(meeting.status);
    statusEl.className = `badge badge-${meeting.status}`;

    const isClosed = meeting.status === 'closed';
    document.getElementById('btn-add-agenda').style.display = isClosed ? 'none' : '';

    // Summary
    const summarySection = document.getElementById('meeting-summary-section');
    if (meeting.summary) {
      summarySection.classList.remove('hidden');
      document.getElementById('meeting-summary-content').innerHTML = this.renderMarkdown(meeting.summary);
    } else {
      summarySection.classList.add('hidden');
    }

    // Render agenda as clickable navigable list
    this.renderAgendaList(meeting);

    // Auto-activate if draft
    if (meeting.status === 'draft') {
      await this.api(`/api/meetings/${meetingId}`, {
        method: 'PUT',
        body: JSON.stringify({ status: 'active' })
      });
      statusEl.textContent = this.statusLabel('active');
      statusEl.className = 'badge badge-active';
    }

    this.connectSSE(meetingId);
  },

  renderAgendaList(meeting) {
    const container = document.getElementById('agenda-container');
    container.innerHTML = meeting.agenda_items.map((item, idx) => {
      const subCount = (item.children || []).length;
      const totalEntries = item.entry_count + (item.children || []).reduce((s, c) => s + (c.entry_count || 0), 0);
      const hasSummary = item.ai_summary ? ' • ✅ synthèse' : '';

      let subHtml = '';
      if (subCount > 0) {
        subHtml = `<div class="agenda-sub-list">
          ${item.children.map(sub => `
            <div class="agenda-sub-item" draggable="true" data-id="${sub.id}" onclick="event.stopPropagation();app.navigate('agenda', ${sub.id})">
              <svg class="drag-handle" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" onmousedown="event.stopPropagation()"><circle cx="8" cy="4" r="2"/><circle cx="16" cy="4" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="20" r="2"/><circle cx="16" cy="20" r="2"/></svg>
              <span class="sub-dot"></span>
              <span style="flex:1">${this.esc(sub.title)}</span>
              <span style="color:var(--text-muted);font-size:0.75rem">${sub.entry_count || 0} entrée${(sub.entry_count || 0) > 1 ? 's' : ''}</span>
              <svg class="agenda-nav-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
            </div>
          `).join('')}
        </div>`;
      }

      return `
        <div class="agenda-nav-item" draggable="true" data-id="${item.id}" onclick="app.navigate('agenda', ${item.id})">
          <svg class="drag-handle" width="16" height="16" viewBox="0 0 24 24" fill="currentColor" onmousedown="event.stopPropagation()"><circle cx="8" cy="4" r="2"/><circle cx="16" cy="4" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="20" r="2"/><circle cx="16" cy="20" r="2"/></svg>
          <span class="agenda-number">${idx + 1}</span>
          <div class="agenda-nav-content">
            <div class="agenda-nav-title">${this.esc(item.title)}</div>
            <div class="agenda-nav-meta">
              <span>${totalEntries} entrée${totalEntries > 1 ? 's' : ''}</span>
              ${subCount > 0 ? `<span>• ${subCount} sous-pt${subCount > 1 ? 's' : ''}</span>` : ''}
              ${hasSummary}
            </div>
          </div>
          <svg class="agenda-nav-arrow" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
        </div>
        ${subHtml}
      `;
    }).join('');

    // Activate drag-and-drop on top-level items
    this.setupDragAndDrop(container, (items) => this.saveAgendaOrder(items));
  },

  // ============= AGENDA DETAIL PAGE =============
  async loadAgendaDetail(agendaId) {
    const item = await this.api(`/api/agenda/${agendaId}`);
    this.currentAgenda = item;

    // Breadcrumb
    const bc = document.getElementById('agenda-breadcrumb');
    let breadcrumbHtml = `<a onclick="app.navigate('list')">Réunions</a><span class="sep">›</span>`;
    if (item.meeting) {
      breadcrumbHtml += `<a onclick="app.navigate('meeting', ${item.meeting.id})">${this.esc(item.meeting.title)}</a><span class="sep">›</span>`;
    }
    if (item.parent) {
      breadcrumbHtml += `<a onclick="app.navigate('agenda', ${item.parent.id})">${this.esc(item.parent.title)}</a><span class="sep">›</span>`;
    }
    breadcrumbHtml += `<span class="current">${this.esc(item.title)}</span>`;
    bc.innerHTML = breadcrumbHtml;

    // Title & notes
    document.getElementById('agenda-detail-title').textContent = item.title;
    const notesEl = document.getElementById('agenda-detail-notes');
    notesEl.innerHTML = item.notes ? `📝 ${this.esc(item.notes)}` : '';
    notesEl.style.display = item.notes ? '' : 'none';

    // Sub-points
    const subContainer = document.getElementById('subpoints-container');
    if (item.children && item.children.length > 0) {
      subContainer.innerHTML = item.children.map((sub, idx) => `
        <div class="agenda-nav-item" draggable="true" data-id="${sub.id}" onclick="app.navigate('agenda', ${sub.id})">
          <svg class="drag-handle" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" onmousedown="event.stopPropagation()"><circle cx="8" cy="4" r="2"/><circle cx="16" cy="4" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="20" r="2"/><circle cx="16" cy="20" r="2"/></svg>
          <span class="agenda-number" style="width:22px;height:22px;font-size:0.7rem;background:rgba(108,92,231,0.3)">${idx + 1}</span>
          <div class="agenda-nav-content">
            <div class="agenda-nav-title">${this.esc(sub.title)}</div>
            <div class="agenda-nav-meta"><span>${sub.entry_count || 0} entrée${(sub.entry_count || 0) > 1 ? 's' : ''}</span></div>
          </div>
          <svg class="agenda-nav-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18l6-6-6-6"/></svg>
        </div>
      `).join('');
      this.setupDragAndDrop(subContainer, (items) => this.saveAgendaOrder(items));
    } else {
      subContainer.innerHTML = '';
    }

    // AI Summary
    const summaryDiv = document.getElementById('agenda-detail-summary');
    if (item.ai_summary) {
      summaryDiv.innerHTML = this.renderMarkdown(item.ai_summary);
      summaryDiv.classList.remove('hidden');
    } else {
      summaryDiv.classList.add('hidden');
    }

    // Entries feed
    const feed = document.getElementById('agenda-detail-feed');
    feed.innerHTML = (item.entries || []).map(e => this.renderEntry(e)).join('');

    // Set meeting context for sub-point creation
    if (item.meeting) {
      this.currentMeeting = { id: item.meeting.id, title: item.meeting.title };
    }

    // SSE
    if (item.meeting_id) this.connectSSE(item.meeting_id);
  },

  // Add text entry from agenda detail page
  async addTextEntryToCurrentAgenda() {
    if (!this.currentAgenda) return;
    const input = document.getElementById('agenda-detail-input');
    const content = input.value.trim();
    if (!content) return;

    const author = document.getElementById('username-input').value.trim() || 'Anonyme';
    await this.api(`/api/agenda/${this.currentAgenda.id}/entries`, {
      method: 'POST',
      body: JSON.stringify({ type: 'text', content, author })
    });
    input.value = '';
  },

  async uploadFileAgenda(input) {
    if (!input.files[0] || !this.currentAgenda) return;
    const author = document.getElementById('username-input').value.trim() || 'Anonyme';
    const formData = new FormData();
    formData.append('file', input.files[0]);
    formData.append('type', 'photo');
    formData.append('author', author);
    await fetch(`/api/agenda/${this.currentAgenda.id}/upload`, { method: 'POST', body: formData }).then(r => r.json()).catch(() => {});
    input.value = '';
    this.toast('Photo ajoutée 📷', 'success');
  },

  async toggleRecordingAgenda() {
    if (!this.currentAgenda) return;
    await this.toggleRecording(this.currentAgenda.id, 'rec-btn-agenda');
  },

  async toggleListeningAgenda() {
    if (!this.currentAgenda) return;
    this.toggleListeningForAgenda(this.currentAgenda.id, 'listen-btn-agenda', 'agenda-detail-input');
  },

  async synthesizeCurrentAgenda() {
    if (!this.currentAgenda) return;
    const btn = document.getElementById('btn-synthesize-agenda');
    btn.classList.add('loading');
    btn.disabled = true;
    try {
      const { summary } = await this.api(`/api/agenda/${this.currentAgenda.id}/synthesize`, { method: 'POST' });
      const summaryDiv = document.getElementById('agenda-detail-summary');
      summaryDiv.innerHTML = this.renderMarkdown(summary);
      summaryDiv.classList.remove('hidden');
      this.toast('Synthèse générée ⚡', 'success');
    } catch (e) {} finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  },

  showAddSubPointModal() {
    if (!this.currentAgenda || !this.currentMeeting) return;
    document.getElementById('modal-agenda').classList.remove('hidden');
    document.getElementById('agenda-title').focus();
    // Store parent context
    this._addSubPointParentId = this.currentAgenda.id;
  },

  renderEntry(entry) {
    const time = new Date(entry.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const icons = { text: '✏️', photo: '📷', audio: '🔊', transcription: '🎤' };

    let content = '';
    if (entry.type === 'text' || entry.type === 'transcription') {
      content = `<p class="entry-text">${this.esc(entry.content)}</p>`;
    } else if (entry.type === 'photo') {
      content = `<p class="entry-text">${this.esc(entry.content)}</p>
        <img class="entry-image" src="${entry.file_path}" alt="Photo" loading="lazy">`;
    } else if (entry.type === 'audio') {
      content = `<audio class="entry-audio" controls src="${entry.file_path}"></audio>`;
    }

    return `
      <div class="entry" id="entry-${entry.id}">
        <div class="entry-icon ${entry.type}">${icons[entry.type] || '📄'}</div>
        <div class="entry-content">
          <div class="entry-meta">
            <span class="entry-author">${this.esc(entry.author)}</span>
            <span class="entry-time">${time}</span>
          </div>
          ${content}
        </div>
      </div>
    `;
  },

  // ============= ENTRIES =============
  async addTextEntry(agendaId) {
    const input = document.getElementById(`input-${agendaId}`);
    if (!input) return;
    const content = input.value.trim();
    if (!content) return;

    const author = document.getElementById('username-input').value.trim() || 'Anonyme';

    await this.api(`/api/agenda/${agendaId}/entries`, {
      method: 'POST',
      body: JSON.stringify({ type: 'text', content, author })
    });

    input.value = '';
    input.style.height = 'auto';
  },

  async uploadFile(agendaId, input) {
    if (!input.files[0]) return;

    const author = document.getElementById('username-input').value.trim() || 'Anonyme';
    const formData = new FormData();
    formData.append('file', input.files[0]);
    formData.append('type', 'photo');
    formData.append('author', author);

    await fetch(`/api/agenda/${agendaId}/upload`, { method: 'POST', body: formData })
      .then(r => r.json())
      .catch(err => this.toast('Erreur upload', 'error'));

    input.value = '';
    this.toast('Photo ajoutée 📷', 'success');
  },

  // ============= AUDIO RECORDING =============
  async toggleRecording(agendaId, btnId) {
    const btn = document.getElementById(btnId || `rec-btn-${agendaId}`);

    if (this.isRecording) {
      this.mediaRecorder.stop();
      this.isRecording = false;
      btn.classList.remove('recording');
      btn.textContent = '🎙️';
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      this.mediaRecorder = new MediaRecorder(stream);
      this.audioChunks = [];

      this.mediaRecorder.ondataavailable = (e) => this.audioChunks.push(e.data);
      this.mediaRecorder.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const blob = new Blob(this.audioChunks, { type: 'audio/webm' });
        const formData = new FormData();
        formData.append('file', blob, `recording-${Date.now()}.webm`);
        formData.append('type', 'audio');
        formData.append('author', document.getElementById('username-input').value.trim() || 'Anonyme');

        await fetch(`/api/agenda/${agendaId}/upload`, { method: 'POST', body: formData });
        this.toast('Enregistrement sauvegardé 🔊', 'success');
      };

      this.mediaRecorder.start();
      this.isRecording = true;
      btn.classList.add('recording');
      btn.textContent = '⏹️';
      this.toast('Enregistrement en cours...', 'info');
    } catch (err) {
      this.toast('Micro non disponible', 'error');
    }
  },

  // ============= SPEECH RECOGNITION =============
  setupSpeechRecognition() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) return;

    this.recognition = new SpeechRecognition();
    this.recognition.lang = 'fr-FR';
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
  },

  toggleListening(agendaId) {
    this.toggleListeningForAgenda(agendaId, `listen-btn-${agendaId}`, `input-${agendaId}`);
  },

  toggleListeningForAgenda(agendaId, btnId, inputId) {
    if (!this.recognition) {
      this.toast('Reconnaissance vocale non supportée par ce navigateur', 'error');
      return;
    }

    const btn = document.getElementById(btnId);

    if (this.isListening) {
      this.recognition.stop();
      this.isListening = false;
      btn.classList.remove('listening');
      btn.textContent = '🗣️';
      return;
    }

    let finalTranscript = '';

    this.recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript + ' ';
        } else {
          interim += event.results[i][0].transcript;
        }
      }
      const input = document.getElementById(inputId);
      if (input) input.value = finalTranscript + interim;
    };

    this.recognition.onend = async () => {
      if (finalTranscript.trim()) {
        const author = document.getElementById('username-input').value.trim() || 'Anonyme';
        await this.api(`/api/agenda/${agendaId}/entries`, {
          method: 'POST',
          body: JSON.stringify({ type: 'transcription', content: finalTranscript.trim(), author })
        });
        const input = document.getElementById(inputId);
        if (input) input.value = '';
      }
      this.isListening = false;
      btn.classList.remove('listening');
      btn.textContent = '🗣️';
    };

    this.recognition.onerror = (e) => {
      if (e.error !== 'no-speech') {
        this.toast(`Erreur reconnaissance: ${e.error}`, 'error');
      }
      this.isListening = false;
      btn.classList.remove('listening');
      btn.textContent = '🗣️';
    };

    try {
      finalTranscript = '';
      this.recognition.start();
      this.isListening = true;
      btn.classList.add('listening');
      btn.textContent = '⏹️';
      this.toast('Dictée vocale active... parlez !', 'info');
    } catch (err) {
      this.toast('Erreur démarrage reconnaissance', 'error');
    }
  },

  // ============= AI SYNTHESIS =============
  async synthesizeAgenda(agendaId) {
    const btn = document.getElementById(`synth-btn-${agendaId}`);
    btn.classList.add('loading');
    btn.disabled = true;

    try {
      const { summary } = await this.api(`/api/agenda/${agendaId}/synthesize`, { method: 'POST' });
      // Update UI
      const card = document.getElementById(`agenda-${agendaId}`);
      let summaryDiv = card.querySelector('.agenda-summary');
      if (!summaryDiv) {
        summaryDiv = document.createElement('div');
        summaryDiv.className = 'agenda-summary';
        card.querySelector('.agenda-synthesis-bar').before(summaryDiv);
      }
      summaryDiv.innerHTML = this.renderMarkdown(summary);
      this.toast('Synthèse générée ⚡', 'success');
    } catch (err) {
      // Error already toasted
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  },

  async synthesizeMeeting() {
    if (!this.currentMeeting) return;

    const btn = document.getElementById('btn-synthesize-all');
    btn.classList.add('loading');
    btn.disabled = true;

    try {
      const { summary } = await this.api(`/api/meetings/${this.currentMeeting.id}/synthesize`, { method: 'POST' });
      const section = document.getElementById('meeting-summary-section');
      section.classList.remove('hidden');
      document.getElementById('meeting-summary-content').innerHTML = this.renderMarkdown(summary);

      // Update status badge
      const statusEl = document.getElementById('meeting-status');
      statusEl.textContent = this.statusLabel('closed');
      statusEl.className = 'badge badge-closed';

      this.toast('Compte-rendu complet généré ! 🎉', 'success');
    } catch (err) {
      // Error already toasted
    } finally {
      btn.classList.remove('loading');
      btn.disabled = false;
    }
  },

  // ============= ADD AGENDA ITEM =============
  showAddAgendaModal() {
    document.getElementById('modal-agenda').classList.remove('hidden');
    document.getElementById('agenda-title').focus();
    this._addSubPointParentId = null;
  },

  async addAgendaItem(e) {
    e.preventDefault();
    if (!this.currentMeeting) return;

    const title = document.getElementById('agenda-title').value.trim();
    const notes = document.getElementById('agenda-notes').value.trim();
    const parentId = this._addSubPointParentId || null;

    await this.api(`/api/meetings/${this.currentMeeting.id}/agenda`, {
      method: 'POST',
      body: JSON.stringify({ title, notes, parent_id: parentId })
    });

    this.closeModals();
    document.getElementById('agenda-title').value = '';
    document.getElementById('agenda-notes').value = '';
    this._addSubPointParentId = null;
    this.toast(parentId ? 'Sous-point ajouté !' : 'Point ajouté !', 'success');

    // Reload current view
    if (this.currentView === 'agenda' && this.currentAgenda) {
      this.loadAgendaDetail(this.currentAgenda.id);
    } else {
      this.loadMeeting(this.currentMeeting.id);
    }
  },

  // ============= SSE =============
  connectSSE(meetingId) {
    this.disconnectSSE();
    this.eventSource = new EventSource(`/api/meetings/${meetingId}/events`);

    this.eventSource.addEventListener('entry-added', (e) => {
      const entry = JSON.parse(e.data);
      // If we're on the agenda detail page for this item, append the entry
      if (this.currentView === 'agenda' && this.currentAgenda && this.currentAgenda.id === entry.agenda_item_id) {
        const feed = document.getElementById('agenda-detail-feed');
        if (feed && !document.getElementById(`entry-${entry.id}`)) {
          feed.insertAdjacentHTML('beforeend', this.renderEntry(entry));
          feed.lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    });

    this.eventSource.addEventListener('agenda-added', (e) => {
      // Refresh meeting or agenda view
      if (this.currentView === 'meeting' && this.currentMeeting) {
        this.loadMeeting(this.currentMeeting.id);
      } else if (this.currentView === 'agenda' && this.currentAgenda) {
        this.loadAgendaDetail(this.currentAgenda.id);
      }
    });

    this.eventSource.addEventListener('agenda-synthesized', (e) => {
      const data = JSON.parse(e.data);
      if (this.currentView === 'agenda' && this.currentAgenda && this.currentAgenda.id === data.id) {
        const summaryDiv = document.getElementById('agenda-detail-summary');
        summaryDiv.innerHTML = this.renderMarkdown(data.ai_summary);
        summaryDiv.classList.remove('hidden');
      }
    });

    this.eventSource.addEventListener('meeting-synthesized', (e) => {
      const data = JSON.parse(e.data);
      const section = document.getElementById('meeting-summary-section');
      section.classList.remove('hidden');
      document.getElementById('meeting-summary-content').innerHTML = this.renderMarkdown(data.summary);
    });
  },

  disconnectSSE() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
  },

  // ============= SEARCH =============
  _searchTimeout: null,

  handleSearch(query) {
    clearTimeout(this._searchTimeout);
    if (query.trim().length < 2) {
      this.closeSearch();
      return;
    }
    this._searchTimeout = setTimeout(() => this.doSearch(query.trim()), 250);
  },

  async doSearch(query) {
    try {
      const data = await this.api(`/api/search?q=${encodeURIComponent(query)}`);
      const panel = document.getElementById('search-results');

      if (data.results.length === 0) {
        panel.innerHTML = `<div class="search-empty">Aucun résultat pour « ${this.esc(query)} »</div>`;
        panel.classList.remove('hidden');
        return;
      }

      const highlight = (text, q) => {
        if (!text) return '';
        const idx = text.toLowerCase().indexOf(q.toLowerCase());
        if (idx === -1) return this.esc(text.substring(0, 60));
        const start = Math.max(0, idx - 20);
        const end = Math.min(text.length, idx + q.length + 30);
        const before = this.esc(text.substring(start, idx));
        const match = this.esc(text.substring(idx, idx + q.length));
        const after = this.esc(text.substring(idx + q.length, end));
        return `${start > 0 ? '…' : ''}${before}<span class="search-highlight">${match}</span>${after}${end < text.length ? '…' : ''}`;
      };

      let html = `<div class="search-results-header">${data.results.length} résultat${data.results.length > 1 ? 's' : ''}</div>`;

      data.results.forEach(r => {
        if (r.type === 'meeting') {
          html += `<div class="search-result-item" onclick="app.closeSearch();app.navigate('meeting',${r.id})">
            <span class="search-result-type">📋</span>
            <span class="search-result-title">${highlight(r.title, query)}</span>
            <span class="search-result-context">${this.formatDate(r.date)}</span>
          </div>`;
        } else if (r.type === 'agenda') {
          html += `<div class="search-result-item" onclick="app.closeSearch();app.navigate('agenda',${r.id})">
            <span class="search-result-type">📌</span>
            <span class="search-result-title">${highlight(r.title, query)}</span>
            <span class="search-result-context">${this.esc(r.meeting_title || '')}</span>
          </div>`;
        } else if (r.type === 'entry') {
          html += `<div class="search-result-item" onclick="app.closeSearch();app.navigate('agenda',${r.agenda_item_id})">
            <span class="search-result-type">${r.entry_type === 'transcription' ? '🎤' : r.entry_type === 'photo' ? '📷' : '💬'}</span>
            <span class="search-result-title">${highlight(r.content, query)}</span>
            <span class="search-result-context">${this.esc(r.agenda_title || '')}</span>
          </div>`;
        }
      });

      panel.innerHTML = html;
      panel.classList.remove('hidden');
    } catch (e) { /* ignore */ }
  },

  closeSearch() {
    document.getElementById('search-results').classList.add('hidden');
    document.getElementById('global-search').value = '';
  },

  // ============= DRAG & DROP =============
  _dragItem: null,

  setupDragAndDrop(container, onReorder) {
    const items = container.querySelectorAll('[draggable="true"]');
    let wasDragged = false;

    items.forEach(item => {
      // Prevent click after drag
      item.addEventListener('click', (e) => {
        if (wasDragged) { e.preventDefault(); e.stopPropagation(); wasDragged = false; }
      }, true);

      item.addEventListener('dragstart', (e) => {
        setTimeout(() => {
          this._dragItem = item;
          item.classList.add('dragging');
          wasDragged = true;
        }, 0);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.dataset.id);
      });

      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        this._clearDragIndicators(container);
        this._dragItem = null;

        // Collect new order and save
        const newOrder = [...container.querySelectorAll('[draggable="true"]')].map((el, idx) => ({
          id: parseInt(el.dataset.id),
          sort_order: idx
        }));

        // Re-number the visual badges
        container.querySelectorAll('.agenda-number').forEach((badge, idx) => {
          badge.textContent = idx + 1;
        });

        if (onReorder) onReorder(newOrder);

        // Allow click again after a tick
        setTimeout(() => { wasDragged = false; }, 100);
      });

      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (item === this._dragItem) return;

        this._clearDragIndicators(container);

        // Determine above/below based on mouse position
        const rect = item.getBoundingClientRect();
        const midY = rect.top + rect.height / 2;
        if (e.clientY < midY) {
          item.classList.add('drag-over-above');
        } else {
          item.classList.add('drag-over-below');
        }
      });

      item.addEventListener('dragleave', (e) => {
        // Only clear if actually leaving (not entering a child)
        if (!item.contains(e.relatedTarget)) {
          item.classList.remove('drag-over-above', 'drag-over-below');
        }
      });

      item.addEventListener('drop', (e) => {
        e.preventDefault();
        if (item === this._dragItem || !this._dragItem) return;

        const isAbove = item.classList.contains('drag-over-above');
        this._clearDragIndicators(container);

        // Animate: briefly highlight the drop spot
        if (isAbove) {
          item.before(this._dragItem);
        } else {
          item.after(this._dragItem);
        }

        // Flash animation
        this._dragItem.style.transition = 'none';
        this._dragItem.style.transform = 'scale(1.03)';
        this._dragItem.style.boxShadow = '0 4px 16px rgba(108, 92, 231, 0.4)';
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            this._dragItem.style.transition = 'transform 0.3s ease, box-shadow 0.3s ease';
            this._dragItem.style.transform = '';
            this._dragItem.style.boxShadow = '';
          });
        });
      });
    });
  },

  _clearDragIndicators(container) {
    container.querySelectorAll('.drag-over-above, .drag-over-below').forEach(el => {
      el.classList.remove('drag-over-above', 'drag-over-below');
    });
  },

  async saveAgendaOrder(items) {
    await this.api('/api/agenda/reorder', {
      method: 'PUT',
      body: JSON.stringify({ items })
    });
  },

  // ============= SETTINGS =============
  async checkGeminiStatus() {
    try {
      const settings = await fetch('/api/settings').then(r => r.json());
      const dot = document.getElementById('settings-dot');
      if (!settings.gemini_ready) {
        dot.classList.remove('hidden');
      } else {
        dot.classList.add('hidden');
      }
    } catch (e) { /* ignore */ }
  },

  async showSettings() {
    document.getElementById('modal-settings').classList.remove('hidden');
    const testResult = document.getElementById('gemini-test-result');
    testResult.classList.add('hidden');

    try {
      const settings = await this.api('/api/settings');
      const statusEl = document.getElementById('gemini-status');

      if (settings.gemini_ready) {
        statusEl.className = 'settings-status active';
        statusEl.innerHTML = `✅ Gemini connecté — modèle: <strong>${settings.current_model}</strong>` + (settings.gemini_api_key_set ? ` — Clé: <code>${settings.gemini_api_key}</code>` : '');
      } else {
        statusEl.className = 'settings-status inactive';
        statusEl.innerHTML = '⚠️ Gemini non configuré — entrez votre clé API ci-dessous';
      }

      // Populate model dropdown
      const modelSelect = document.getElementById('settings-model');
      if (settings.available_models) {
        modelSelect.innerHTML = settings.available_models.map(m =>
          `<option value="${m.id}" ${m.id === settings.current_model ? 'selected' : ''}>${m.name}</option>`
        ).join('');
      }

      document.getElementById('settings-api-key').value = '';
    } catch (e) { /* ignore */ }
  },

  async saveApiKey() {
    const key = document.getElementById('settings-api-key').value.trim();
    const modelId = document.getElementById('settings-model').value;
    const btn = document.getElementById('btn-save-key');
    btn.classList.add('loading');

    try {
      const body = { model_id: modelId };
      if (key) body.gemini_api_key = key;

      const result = await this.api('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(body)
      });

      this.toast(result.message, result.success ? 'success' : 'info');
      this.checkGeminiStatus();

      const statusEl = document.getElementById('gemini-status');
      if (result.gemini_ready) {
        statusEl.className = 'settings-status active';
        statusEl.innerHTML = `✅ Gemini connecté — modèle: <strong>${result.current_model}</strong>`;
      } else {
        statusEl.className = 'settings-status inactive';
        statusEl.innerHTML = '⚠️ Gemini non configuré';
      }
    } catch (e) { /* error already toasted */ } finally {
      btn.classList.remove('loading');
    }
  },

  async testGemini() {
    const btn = document.getElementById('btn-test-gemini');
    const resultDiv = document.getElementById('gemini-test-result');
    btn.classList.add('loading');
    resultDiv.classList.add('hidden');

    try {
      const result = await this.api('/api/settings/test-gemini', { method: 'POST' });
      resultDiv.className = 'settings-test-result success';
      resultDiv.innerHTML = `✅ <strong>Test réussi !</strong><br>Réponse: ${this.esc(result.response)}`;
      resultDiv.classList.remove('hidden');
    } catch (e) {
      resultDiv.className = 'settings-test-result error';
      resultDiv.innerHTML = `❌ <strong>Test échoué</strong><br>${this.esc(e.message)}`;
      resultDiv.classList.remove('hidden');
    } finally {
      btn.classList.remove('loading');
    }
  },

  // ============= MODALS =============
  closeModals() {
    document.querySelectorAll('.modal-overlay').forEach(m => m.classList.add('hidden'));
  },

  // ============= UTILITIES =============
  esc(str) {
    const div = document.createElement('div');
    div.textContent = str || '';
    return div.innerHTML;
  },

  formatDate(dateStr) {
    const d = new Date(dateStr + 'T00:00:00');
    return d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  },

  statusLabel(status) {
    return { draft: 'Brouillon', active: 'En cours', closed: 'Terminée' }[status] || status;
  },

  renderMarkdown(text) {
    if (!text) return '';
    return text
      .replace(/^### (.*$)/gm, '<h3>$1</h3>')
      .replace(/^## (.*$)/gm, '<h2>$1</h2>')
      .replace(/^# (.*$)/gm, '<h1>$1</h1>')
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.*?)\*/g, '<em>$1</em>')
      .replace(/^- (.*$)/gm, '<li>$1</li>')
      .replace(/^(\d+)\. (.*$)/gm, '<li>$2</li>')
      .replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>')
      .replace(/\n\n/g, '</p><p>')
      .replace(/\n/g, '<br>');
  },

  toast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `${{ success: '✅', error: '❌', info: 'ℹ️' }[type] || 'ℹ️'} ${this.esc(message)}`;
    container.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(20px)';
      toast.style.transition = '0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3500);
  }
};

// Start
document.addEventListener('DOMContentLoaded', () => app.init());

// Close modals on escape
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') app.closeModals();
});

// Close modals on overlay click
document.addEventListener('click', (e) => {
  if (e.target.classList.contains('modal-overlay')) app.closeModals();
});
