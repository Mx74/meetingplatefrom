const { GoogleGenerativeAI } = require('@google/generative-ai');

let genAI = null;
let model = null;
let currentModelName = 'gemini-3-flash-preview';

const AVAILABLE_MODELS = [
  // Gemini 3.x
  { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro — le plus puissant, reasoning avancé' },
  { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash — performances frontier, coût réduit' },
  { id: 'gemini-3.1-flash-lite-preview', name: 'Gemini 3.1 Flash Lite — ultra efficace, haut volume' },
  // Gemini 2.5
  { id: 'gemini-2.5-pro-preview-05-06', name: 'Gemini 2.5 Pro — très puissant, stable' },
  { id: 'gemini-2.5-flash-preview-05-20', name: 'Gemini 2.5 Flash — rapide et performant' },
  // Gemini 2.0
  { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash — rapide, rapport qualité/coût' },
];

function initGemini(apiKey, modelId) {
  const key = apiKey || process.env.GEMINI_API_KEY;
  if (!key) {
    console.warn('⚠️  GEMINI_API_KEY not set — AI features disabled');
    model = null;
    return false;
  }
  currentModelName = modelId || currentModelName;
  genAI = new GoogleGenerativeAI(key);
  model = genAI.getGenerativeModel({ model: currentModelName });
  console.log(`✅ Gemini AI initialized (model: ${currentModelName})`);
  return true;
}

function isGeminiReady() {
  return model !== null;
}

function getModelInfo() {
  return { current: currentModelName, available: AVAILABLE_MODELS };
}

// Retry wrapper for rate limits
async function generateWithRetry(prompt, maxRetries = 2) {
  if (!model) throw new Error('Gemini non configuré — allez dans Paramètres pour entrer votre clé API');

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await model.generateContent(prompt);
      return result.response.text();
    } catch (err) {
      const is429 = err.message && err.message.includes('429');
      if (is429 && attempt < maxRetries) {
        // Extract wait time from error or default to 10s
        const waitMatch = err.message.match(/retry in ([\d.]+)s/i);
        const waitSec = waitMatch ? Math.min(parseFloat(waitMatch[1]), 30) : 10;
        console.log(`⏳ Rate limited, waiting ${waitSec}s before retry ${attempt + 1}/${maxRetries}...`);
        await new Promise(r => setTimeout(r, waitSec * 1000));
      } else if (is429) {
        throw new Error('Quota API Gemini épuisé — attendez quelques secondes et réessayez, ou passez sur un modèle plus léger dans les Paramètres');
      } else {
        throw err;
      }
    }
  }
}

async function synthesizeAgendaItem(agendaTitle, entries) {
  const entriesText = entries.map(e => {
    const time = new Date(e.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    if (e.type === 'text') return `[${time}] ${e.author}: ${e.content}`;
    if (e.type === 'transcription') return `[${time}] 🎤 ${e.author} (transcription): ${e.content}`;
    if (e.type === 'photo') return `[${time}] 📷 ${e.author} a partagé une photo`;
    if (e.type === 'audio') return `[${time}] 🔊 ${e.author} a enregistré un audio`;
    return `[${time}] ${e.content}`;
  }).join('\n');

  const prompt = `Tu es un assistant de réunion professionnel. Voici les notes et échanges capturés pour le point d'ordre du jour "${agendaTitle}":

${entriesText}

Produis une synthèse structurée en français avec:
1. **Résumé** — 2-3 phrases résumant la discussion
2. **Décisions prises** — liste des décisions (ou "Aucune" si pas de décision)
3. **Actions à mener** — liste des tâches avec responsable si mentionné (ou "Aucune")
4. **Points en suspens** — questions ou sujets à revisiter (ou "Aucun")

Sois concis et factuel. N'invente rien qui n'est pas dans les notes.`;

  return generateWithRetry(prompt);
}

async function synthesizeMeeting(meetingTitle, meetingDate, agendaItems) {
  const agendaText = agendaItems.map(item => {
    const summary = item.ai_summary || '(pas encore synthétisé)';
    return `## ${item.title}\n${summary}`;
  }).join('\n\n');

  const prompt = `Tu es un assistant de réunion professionnel. Voici les synthèses par point d'ordre du jour de la réunion "${meetingTitle}" du ${meetingDate}:

${agendaText}

Produis un compte-rendu de réunion complet et structuré en français avec:

# Compte-rendu — ${meetingTitle}
**Date:** ${meetingDate}

1. **Vue d'ensemble** — Résumé global de la réunion en 3-4 phrases
2. **Synthèse par point** — Reprends chaque point avec ses décisions et actions
3. **Récapitulatif des décisions** — Toutes les décisions prises dans la réunion
4. **Plan d'action** — Toutes les actions à mener, avec responsable et échéance si mentionnés
5. **Points en suspens** — Tout ce qui reste à trancher

Sois concis, professionnel et factuel.`;

  return generateWithRetry(prompt);
}

module.exports = { initGemini, isGeminiReady, getModelInfo, synthesizeAgendaItem, synthesizeMeeting };
