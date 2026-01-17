const CACHE_DURATION = 1000 * 60 * 60;
const MAX_CACHE_SIZE = 200;
let scoreCache = new Map();
let scrolledPosts = [];
let isPausedGlobal = false;

const STOP_WORDS = new Set(['the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did', 'will', 'would', 'could', 'should', 'may', 'might',
  'must', 'shall', 'can', 'need', 'dare', 'ought', 'used', 'to', 'of', 'in', 'for', 'on', 'with',
  'at', 'by', 'from', 'as', 'into', 'through', 'during', 'before', 'after', 'above', 'below',
  'between', 'under', 'again', 'further', 'then', 'once', 'here', 'there', 'when', 'where',
  'why', 'how', 'all', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor',
  'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'just', 'and', 'but', 'if', 'or',
  'because', 'until', 'while', 'this', 'that', 'these', 'those', 'i', 'me', 'my', 'myself',
  'we', 'our', 'you', 'your', 'he', 'him', 'his', 'she', 'her', 'it', 'its', 'they', 'them']);

function getCacheKey(postId, text) {
  return `${postId}::${text.slice(0, 100)}`;
}

function evictOldCache() {
  if (scoreCache.size <= MAX_CACHE_SIZE) return;
  const entries = [...scoreCache.entries()];
  entries.sort((a, b) => a[1].timestamp - b[1].timestamp);
  const toDelete = entries.slice(0, entries.length - MAX_CACHE_SIZE);
  toDelete.forEach(([key]) => scoreCache.delete(key));
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({
    enabled: true,
    threshold: 40,
    filterMode: 'dim',
    showReasons: true,
    postsPerBatch: 10,
    hideJobAnnouncements: false,
    hideCertificates: false,
    hideMilestones: false,
    learnedPatterns: { positive: [], negative: [] }
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'SCORE_POST') {
    handleScoreRequest(message.postId, message.text)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (message.type === 'SUMMARIZE_POST') {
    handleSummarizeRequest(message.text)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (message.type === 'TRACK_POST') {
    scrolledPosts.push({ text: message.text, score: message.score, timestamp: Date.now() });
    if (scrolledPosts.length > 50) scrolledPosts.shift();
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'GET_SESSION_SUMMARY') {
    handleSessionSummary()
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true;
  }

  if (message.type === 'USER_FEEDBACK') {
    handleUserFeedback(message.postId, message.text, message.score, message.feedback);
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'GET_SETTINGS') {
    chrome.storage.local.get([
      'enabled', 'threshold', 'filterMode', 'showReasons', 'apiKey',
      'postsPerBatch', 'hideJobAnnouncements', 'hideCertificates', 'hideMilestones'
    ], (data) => {
      data.isPaused = isPausedGlobal;
      sendResponse(data);
    });
    return true;
  }

  if (message.type === 'GET_PAUSE_STATE') {
    sendResponse({ isPaused: isPausedGlobal });
    return true;
  }

  if (message.type === 'SET_PAUSE_STATE') {
    isPausedGlobal = message.isPaused;
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, {
          type: message.isPaused ? 'PAUSE_SCORING' : 'RESUME_SCORING'
        });
      }
    });
    sendResponse({ success: true });
    return true;
  }

  if (message.type === 'CLEAN_FEED') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, { type: 'TRIGGER_CLEAN' });
      }
    });
    sendResponse({ success: true });
    return true;
  }
});

async function handleUserFeedback(postId, text, score, feedback) {
  const stored = await chrome.storage.local.get(['learnedPatterns']);
  const patterns = stored.learnedPatterns || { positive: [], negative: [] };

  const words = extractKeywords(text);

  if (feedback === 'good') {
    patterns.positive.push({ words, score, timestamp: Date.now() });
    if (patterns.positive.length > 100) patterns.positive.shift();
  } else {
    patterns.negative.push({ words, score, timestamp: Date.now() });
    if (patterns.negative.length > 100) patterns.negative.shift();
  }

  await chrome.storage.local.set({ learnedPatterns: patterns });
}

function extractKeywords(text) {
  const words = text.toLowerCase()
    .replace(/[^\w\s]/g, '')
    .split(/\s+/)
    .filter(w => w.length > 4 && !STOP_WORDS.has(w));

  const freq = {};
  words.forEach(w => freq[w] = (freq[w] || 0) + 1);

  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([word]) => word);
}

async function applyLearnedAdjustment(text, baseScore) {
  const stored = await chrome.storage.local.get(['learnedPatterns']);
  const patterns = stored.learnedPatterns || { positive: [], negative: [] };

  if (patterns.positive.length === 0 && patterns.negative.length === 0) {
    return 0;
  }

  const textWords = new Set(text.toLowerCase().split(/\s+/));
  const TWO_WEEKS = 14 * 24 * 60 * 60 * 1000;
  const now = Date.now();

  let posMatches = 0;
  let negMatches = 0;

  patterns.positive.forEach(p => {
    if (now - p.timestamp > TWO_WEEKS) return;
    const matches = p.words.filter(w => textWords.has(w)).length;
    if (matches >= 2) posMatches++;
  });

  patterns.negative.forEach(p => {
    if (now - p.timestamp > TWO_WEEKS) return;
    const matches = p.words.filter(w => textWords.has(w)).length;
    if (matches >= 2) negMatches++;
  });

  let adjustment = 0;
  if (posMatches > negMatches) {
    adjustment = Math.min(15, posMatches * 5);
  } else if (negMatches > posMatches) {
    adjustment = -Math.min(15, negMatches * 5);
  }

  return adjustment;
}

async function handleSessionSummary() {
  const tenMinutesAgo = Date.now() - (10 * 60 * 1000);
  const recentPosts = scrolledPosts.filter(p => p.timestamp > tenMinutesAgo);

  if (recentPosts.length === 0) {
    return { summary: 'No posts scored in the last 10 minutes.' };
  }

  const scores = recentPosts.map(p => p.score);
  const avgScore = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  const highSignal = recentPosts.filter(p => p.score >= 60);
  const lowSignal = recentPosts.filter(p => p.score < 40);

  let summary = `Scored ${recentPosts.length} posts | Avg: ${avgScore}\n`;
  summary += `High signal: ${highSignal.length} | Low signal: ${lowSignal.length}\n\n`;

  if (highSignal.length > 0) {
    summary += 'Top posts:\n';
    highSignal.slice(0, 3).forEach(p => {
      const snippet = p.text.slice(0, 60).replace(/\n/g, ' ');
      summary += `• [${p.score}] ${snippet}...\n`;
    });
  }

  return { summary };
}

async function handleScoreRequest(postId, text) {
  const cacheKey = getCacheKey(postId, text);
  const cached = scoreCache.get(cacheKey);
  if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
    return cached.result;
  }

  const localAnalysis = calculateLocalScore(text);
  const localConfidence = calculateLocalConfidence(localAnalysis);

  const settings = await chrome.storage.local.get(['apiKey']);
  let llmAnalysis = null;
  let llmConfidence = 0;

  if (settings.apiKey) {
    try {
      const llmResult = await callGeminiAPI(settings.apiKey, text);
      llmAnalysis = llmResult;
      llmConfidence = llmResult.confidence || 0.5;
    } catch (err) {
      console.warn('Gemini API failed:', err.message);
    }
  }

  let noiseScore;
  let reasons = [...localAnalysis.reasons];

  if (llmAnalysis !== null) {
    const totalConfidence = localConfidence + llmConfidence;
    const localWeight = localConfidence / totalConfidence;
    const llmWeight = llmConfidence / totalConfidence;

    noiseScore = Math.round(localAnalysis.score * localWeight + llmAnalysis.score * llmWeight);
    reasons = [...reasons, ...llmAnalysis.reasons];
  } else {
    noiseScore = localAnalysis.score;
  }

  let signalScore = Math.max(0, Math.min(100, 100 - noiseScore));

  const learnedAdjustment = await applyLearnedAdjustment(text, signalScore);
  signalScore = Math.max(0, Math.min(100, signalScore + learnedAdjustment));

  if (learnedAdjustment !== 0) {
    reasons.push(learnedAdjustment > 0 ? 'Matches your preferred content' : 'Matches content you disliked');
  }

  const result = {
    score: signalScore,
    reasons: reasons.slice(0, 5),
    isLocal: llmAnalysis === null,
    breakdown: localAnalysis.breakdown,
    confidence: llmAnalysis ? Math.round((localConfidence + llmConfidence) / 2 * 100) : Math.round(localConfidence * 100)
  };

  scoreCache.set(cacheKey, { result, timestamp: Date.now() });
  evictOldCache();

  return result;
}

function calculateLocalConfidence(analysis) {
  const patternCount = Object.keys(analysis.breakdown).length;
  if (patternCount >= 4) return 0.9;
  if (patternCount >= 3) return 0.8;
  if (patternCount >= 2) return 0.7;
  if (patternCount >= 1) return 0.6;
  return 0.4;
}

async function handleSummarizeRequest(text) {
  const settings = await chrome.storage.local.get(['apiKey']);

  if (!settings.apiKey) {
    return { summary: localSummarize(text) };
  }

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${settings.apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `Summarize the key point of this LinkedIn post in 1-2 sentences. Focus on the main message or takeaway. Be direct and concise:\n\n${text}`
            }]
          }],
          generationConfig: {
            temperature: 0.3,
            maxOutputTokens: 100
          }
        })
      }
    );

    const data = await response.json();
    if (data.candidates && data.candidates[0]?.content?.parts?.[0]?.text) {
      return { summary: data.candidates[0].content.parts[0].text.trim() };
    }
    return { summary: localSummarize(text) };
  } catch (err) {
    return { summary: localSummarize(text) };
  }
}

function localSummarize(text) {
  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 15);
  if (sentences.length === 0) return text.slice(0, 150) + '...';
  if (sentences.length === 1) return sentences[0].trim() + '.';
  return sentences.slice(0, 2).map(s => s.trim()).join('. ') + '.';
}

function calculateLocalScore(text) {
  let score = 0;
  let reasons = [];
  let breakdown = {};

  let formatScore = 0;
  let contentScore = 0;
  let engagementScore = 0;

  const lines = text.split('\n').filter(l => l.trim());
  const avgWordsPerLine = lines.reduce((sum, l) => sum + l.split(/\s+/).length, 0) / Math.max(lines.length, 1);
  if (lines.length > 5 && avgWordsPerLine < 8) {
    formatScore += 25;
    reasons.push('Broetry format');
    breakdown.broetry = 25;
  }

  const emojiCount = (text.match(/[\u{1F300}-\u{1F9FF}]/gu) || []).length;
  if (emojiCount > 5) {
    const emojiPenalty = Math.min(15, emojiCount * 2);
    formatScore += emojiPenalty;
    reasons.push(`Emoji spam (${emojiCount})`);
    breakdown.emojis = emojiPenalty;
  }

  const listPatterns = [
    /here are \d+ (things|lessons|tips|ways|reasons|mistakes|habits)/i,
    /\d+ (things|lessons|tips) i learned/i,
    /thread 🧵/i, /a thread/i, /1\//i
  ];
  if (listPatterns.some(p => p.test(text))) {
    formatScore += 8;
    reasons.push('Listicle format');
    breakdown.listicle = 8;
  }

  formatScore = Math.min(35, formatScore);

  const engagementBait = [
    /agree\s*\?/i, /thoughts\s*\?/i, /what do you think\s*\?/i,
    /comment below/i, /share if you/i, /like if you/i,
    /repost this/i, /tag someone/i, /drop a/i, /let me know in the comments/i,
    /who else/i, /am i the only one/i, /hot take/i
  ];
  const baitMatches = engagementBait.filter(p => p.test(text)).length;
  if (baitMatches > 0) {
    const baitPenalty = Math.min(20, baitMatches * 10);
    engagementScore += baitPenalty;
    reasons.push(`Engagement bait (${baitMatches})`);
    breakdown.engagementBait = baitPenalty;
  }

  const announcementPhrases = [
    /i('m| am) (excited|thrilled|honored|humbled|blessed|delighted|proud)/i,
    /excited to (announce|share|reveal)/i,
    /thrilled to (announce|share|join)/i,
    /proud to (announce|share)/i,
    /big news/i, /huge announcement/i
  ];
  if (announcementPhrases.some(p => p.test(text))) {
    engagementScore += 10;
    reasons.push('Template announcement');
    breakdown.announcements = 10;
  }

  engagementScore = Math.min(30, engagementScore);

  const humbleBrags = [
    /i never expected/i, /i('m| am) humbled/i,
    /against all odds/i, /from nothing to/i,
    /people told me i couldn't/i, /they said it was impossible/i,
    /i was rejected/i, /after \d+ rejections/i,
    /i dropped out/i, /failed \d+ times/i
  ];
  if (humbleBrags.some(p => p.test(text))) {
    contentScore += 15;
    reasons.push('Humblebrag pattern');
    breakdown.humbleBrags = 15;
  }

  const genericPlatitudes = [
    /hard work pays off/i, /believe in yourself/i,
    /never give up/i, /success is a journey/i,
    /hustle culture/i, /grind never stops/i,
    /failure is not an option/i, /dream big/i,
    /be the change/i, /growth happens outside/i,
    /your network is your net worth/i, /work smarter not harder/i,
    /winners never quit/i, /mindset is everything/i,
    /consistency is key/i, /trust the process/i
  ];
  const platitudeMatches = genericPlatitudes.filter(p => p.test(text)).length;
  if (platitudeMatches > 0) {
    const platitudePenalty = Math.min(20, platitudeMatches * 8);
    contentScore += platitudePenalty;
    reasons.push(`Generic platitudes (${platitudeMatches})`);
    breakdown.platitudes = platitudePenalty;
  }

  const ngramScore = calculateNgramRepetition(text);
  if (ngramScore > 0) {
    contentScore += ngramScore;
    reasons.push('Repetitive phrasing');
    breakdown.ngram = ngramScore;
  }

  const templateScore = detectSentenceTemplates(text);
  if (templateScore > 0) {
    contentScore += templateScore;
    reasons.push('Template sentences');
    breakdown.templates = templateScore;
  }

  const densityScore = calculateIdeaDensity(text);
  if (densityScore > 0) {
    contentScore += densityScore;
    reasons.push('Low idea density');
    breakdown.density = densityScore;
  }

  contentScore = Math.min(35, contentScore);

  score = formatScore + engagementScore + contentScore;

  return { score: Math.min(100, score), reasons, breakdown };
}

function calculateNgramRepetition(text) {
  const words = text.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/);
  if (words.length < 20) return 0;

  const trigrams = {};
  for (let i = 0; i < words.length - 2; i++) {
    const trigram = `${words[i]} ${words[i + 1]} ${words[i + 2]}`;
    trigrams[trigram] = (trigrams[trigram] || 0) + 1;
  }

  const repeatedCount = Object.values(trigrams).filter(v => v > 1).length;
  const repetitionRatio = repeatedCount / Object.keys(trigrams).length;

  if (repetitionRatio > 0.15) return 12;
  if (repetitionRatio > 0.1) return 8;
  if (repetitionRatio > 0.05) return 4;
  return 0;
}

function detectSentenceTemplates(text) {
  const templates = [
    /^(i|we|my|our) (learned|realized|discovered|found out)/im,
    /^(here's|here is) (what|the thing|why)/im,
    /^(the truth is|truth:|real talk:)/im,
    /^(stop|start|don't|never|always) \w+ing/im,
    /^(lesson|takeaway|reminder|note to self):/im,
    /^(unpopular opinion|controversial take):/im,
    /^\d+\.\s/m
  ];

  const matches = templates.filter(t => t.test(text)).length;
  if (matches >= 3) return 12;
  if (matches >= 2) return 8;
  if (matches >= 1) return 4;
  return 0;
}

function calculateIdeaDensity(text) {
  const words = text.split(/\s+/).filter(w => w.length > 0);
  const sentences = text.split(/[.!?]+/).filter(s => s.trim().length > 0);

  if (words.length < 50) return 0;

  const contentWords = words.filter(w => !STOP_WORDS.has(w.toLowerCase()) && w.length > 2);
  const uniqueContentWords = new Set(contentWords.map(w => w.toLowerCase()));

  const lexicalDiversity = uniqueContentWords.size / contentWords.length;
  const avgSentenceLength = words.length / sentences.length;

  if (lexicalDiversity < 0.3 && avgSentenceLength < 12) return 12;
  if (lexicalDiversity < 0.4 && avgSentenceLength < 10) return 8;
  if (lexicalDiversity < 0.5 && avgSentenceLength < 8) return 4;
  return 0;
}

async function callGeminiAPI(apiKey, text) {
  const prompt = `Analyze this LinkedIn post for CONTENT QUALITY. Score 0-100 where:
- 0: Original insight, actionable, authentic voice
- 50: Average quality, some value
- 100: Noise - template-driven, no novel insight

Post:
"""
${text.slice(0, 1200)}
"""

Respond with JSON only:
{"score": <0-100>, "confidence": <0-1>, "reasons": ["<reason1>", "<reason2>"]}`;

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 150
        }
      })
    }
  );

  const data = await response.json();

  if (data.error) {
    throw new Error(data.error.message);
  }

  const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
  const jsonMatch = responseText.match(/\{[\s\S]*\}/);

  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      return {
        score: Math.min(100, Math.max(0, parsed.score || 50)),
        confidence: Math.min(1, Math.max(0.2, parsed.confidence || 0.5)),
        reasons: parsed.reasons || []
      };
    } catch (e) {
      return { score: 50, confidence: 0.3, reasons: [] };
    }
  }

  return { score: 50, confidence: 0.3, reasons: [] };
}
