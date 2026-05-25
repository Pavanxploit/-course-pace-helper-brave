// src/quiz-ai.js
// AI Question Answering Module for Course Pace Helper
// Detects Coursera quizzes/tests and provides AI-powered answer assistance

(() => {
  'use strict';

  const QUIZ_SETTINGS_KEY = 'coursePaceQuizSettings';
  const QUIZ_HISTORY_KEY = 'coursePaceQuizHistory';

  const defaults = {
    aiEnabled: false,
    apiProvider: 'openai',    // 'openai' | 'anthropic' | 'custom'
    apiEndpoint: '',
    apiKey: '',
    model: 'gpt-4o-mini',
    autoDetect: true,
    showHints: true,
    confidenceThreshold: 0.6,
    maxQuestions: 10
  };

  let settings = { ...defaults };
  let quizObserver = null;
  let quizPanel = null;
  let detectedQuestions = [];
  let processedQuestions = new WeakSet();
  let answerCache = new Map(); // pageKey -> { questionHash -> answer }
  let currentPageKey = '';
  let isProcessing = false;

  // ---------- Utilities ----------

  const pageKey = () => `${location.origin}${location.pathname}`;

  const hashString = (str) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash |= 0;
    }
    return `q_${Math.abs(hash)}`;
  };

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // ---------- Storage ----------

  const loadSettings = async () => {
    try {
      const stored = await chrome.storage.sync.get(QUIZ_SETTINGS_KEY);
      if (stored[QUIZ_SETTINGS_KEY]) {
        settings = { ...defaults, ...stored[QUIZ_SETTINGS_KEY] };
      }
    } catch { /* use defaults */ }
  };

  const saveSettings = async () => {
    await chrome.storage.sync.set({ [QUIZ_SETTINGS_KEY]: settings });
  };

  const loadHistory = async () => {
    try {
      const stored = await chrome.storage.local.get(QUIZ_HISTORY_KEY);
      if (stored[QUIZ_HISTORY_KEY]) {
        answerCache = new Map(Object.entries(stored[QUIZ_HISTORY_KEY]));
      }
    } catch { /* empty */ }
  };

  const saveHistory = async () => {
    const obj = {};
    for (const [key, val] of answerCache) {
      obj[key] = val;
    }
    // Keep only last 50 pages
    const entries = Object.entries(obj).slice(-50);
    const trimmed = Object.fromEntries(entries);
    await chrome.storage.local.set({ [QUIZ_HISTORY_KEY]: trimmed });
  };

  // ---------- Quiz Detection ----------

  const QUIZ_SELECTORS = [
    // Coursera specific quiz containers
    '[data-test="quiz"]',
    '[data-test="assessment"]',
    '[data-test="exam"]',
    '[data-e2e="quiz-container"]',
    '.rc-Quiz',
    '.rc-Assessment',
    // Generic quiz/question patterns
    '[class*="quiz"]',
    '[class*="Quiz"]',
    'form[class*="assessment"]',
    'div[class*="assessment-question"]',
    // Question containers
    '[data-test*="question"]',
    '.question-container',
    '[class*="question-container"]',
    '.rc-Question',
    // Common question types
    '.multiple-choice-question',
    '.single-select-question',
    '.multi-select-question',
    '.text-input-question',
    // Coursera specific item selectors
    '[data-test="question"]',
    '.css-1dbjc4n', // common Coursera wrapper
    '[class*="horizontal-box"]',
    '[class*="vertical-box"]'
  ];

  const QUESTION_TEXT_SELECTORS = [
    '.question-text',
    '[data-test="question-text"]',
    '.question-title',
    '.question-prompt',
    '[class*="question-text"]',
    '[class*="question-title"]',
    '[class*="question-prompt"]',
    'p:first-child',
    'strong',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6'
  ];

  const OPTION_SELECTORS = [
    '[data-test="option"]',
    '[data-test="answer"]',
    '.option-label',
    '.answer-option',
    '.rc-Option',
    'label',
    'input[type="radio"] ~ span',
    'input[type="checkbox"] ~ span',
    '[role="radio"]',
    '[role="checkbox"]',
    '[class*="option"]',
    '[class*="Option"]'
  ];

  const findQuizContainers = () => {
    const containers = [];
    for (const sel of QUIZ_SELECTORS) {
      try {
        const found = document.querySelectorAll(sel);
        for (const el of found) {
          // Avoid duplicates and ensure the element is visible
          if (el.offsetParent !== null && !containers.some(c => c.contains(el) || el.contains(c))) {
            containers.push(el);
          }
        }
      } catch { /* invalid selector, skip */ }
    }
    return containers;
  };

  const extractQuestions = () => {
    const containers = findQuizContainers();
    const questions = [];

    // Strategy 1: Extract from known quiz containers
    for (const container of containers) {
      const questionElements = container.querySelectorAll('[data-test="question"], .rc-Question, [class*="question-container"]');
      
      if (questionElements.length > 0) {
        for (const qEl of questionElements) {
          if (processedQuestions.has(qEl)) continue;
          const question = parseQuestionElement(qEl);
          if (question) {
            question.element = qEl;
            questions.push(question);
            processedQuestions.add(qEl);
          }
        }
      } else {
        // Strategy 2: Try to detect questions by structure
        const potentialQuestions = detectQuestionsByStructure(container);
        for (const q of potentialQuestions) {
          if (q.element && !processedQuestions.has(q.element)) {
            questions.push(q);
            processedQuestions.add(q.element);
          }
        }
      }
    }

    // Strategy 3: Fallback — look for question-like structures on the page
    if (questions.length === 0) {
      const fallbackQuestions = detectQuestionsFallback();
      for (const q of fallbackQuestions) {
        if (q.element && !processedQuestions.has(q.element)) {
          questions.push(q);
          processedQuestions.add(q.element);
        }
      }
    }

    return questions;
  };

  const parseQuestionElement = (el) => {
    try {
      // Find question text
      let questionText = '';
      for (const sel of QUESTION_TEXT_SELECTORS) {
        const found = el.querySelector(sel);
        if (found && found.textContent.trim()) {
          questionText = found.textContent.trim();
          break;
        }
      }

      if (!questionText) {
        // Just get the first meaningful text block
        const textNodes = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
        let node;
        while (node = walker.nextNode()) {
          const text = node.textContent.trim();
          if (text.length > 10) textNodes.push(text);
        }
        questionText = textNodes[0] || '';
      }

      if (!questionText || questionText.length < 5) return null;

      // Find options/answers
      const options = [];
      const optionEls = el.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
      
      if (optionEls.length > 0) {
        for (const input of optionEls) {
          const parent = input.closest('label, [class*="option"], [class*="Option"], div') || input;
          const labelText = parent.textContent.replace(input.textContent, '').trim();
          const sibling = input.nextElementSibling;
          const text = sibling ? sibling.textContent.trim() : labelText;
          if (text) {
            options.push({
              text,
              element: parent,
              input,
              type: input.type === 'checkbox' || input.getAttribute('role') === 'checkbox' ? 'checkbox' : 'radio'
            });
          }
        }
      } else {
        // Try to find option text blocks
        const optionBlocks = el.querySelectorAll('[data-test="option"], .rc-Option, label');
        for (const block of optionBlocks) {
          const text = block.textContent.trim();
          if (text && text.length > 0 && text !== questionText) {
            const input = block.querySelector('input[type="radio"], input[type="checkbox"]');
            options.push({
              text,
              element: block,
              input,
              type: input ? (input.type === 'checkbox' ? 'checkbox' : 'radio') : 'radio'
            });
          }
        }
      }

      // Determine question type
      const hasMultiple = options.some(o => o.type === 'checkbox') || 
                          el.querySelectorAll('input[type="checkbox"]').length > 1;
      const questionType = hasMultiple ? 'multiple-select' : 
                           options.length > 0 ? 'single-select' : 'text-input';

      // Check for text inputs
      const textInputs = el.querySelectorAll('input[type="text"], textarea, [contenteditable="true"]');

      return {
        id: hashString(questionText),
        text: questionText,
        type: questionType,
        options,
        hasTextInput: textInputs.length > 0,
        textInputs: [...textInputs],
        element: el,
        confidence: 0.7,
        answered: false,
        answer: null
      };
    } catch {
      return null;
    }
  };

  const detectQuestionsByStructure = (container) => {
    const questions = [];
    
    // Look for patterns: a heading/text followed by radio/checkbox inputs
    const blocks = container.children;
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (processedQuestions.has(block)) continue;
      
      const inputs = block.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]');
      if (inputs.length > 0) {
        const maybeQuestion = parseQuestionElement(block);
        if (maybeQuestion) {
          questions.push(maybeQuestion);
        }
      }
    }
    
    return questions;
  };

  const detectQuestionsFallback = () => {
    const questions = [];
    
    // Find all input groups that look like quiz questions
    const forms = document.querySelectorAll('form');
    for (const form of forms) {
      if (processedQuestions.has(form)) continue;
      
      const fieldset = form.querySelectorAll('fieldset');
      if (fieldset.length > 0) {
        for (const fs of fieldset) {
          const q = parseQuestionElement(fs);
          if (q) questions.push(q);
        }
      } else {
        // Try to split by hr or section breaks
        const sections = form.querySelectorAll('hr, [class*="separator"], [class*="divider"]');
        if (sections.length > 0) {
          for (const section of sections) {
            const parent = section.parentElement;
            if (parent) {
              const q = parseQuestionElement(parent);
              if (q) questions.push(q);
            }
          }
        }
        
        // Last resort: treat the whole form as one question
        if (questions.length === 0) {
          const q = parseQuestionElement(form);
          if (q) questions.push(q);
        }
      }
    }

    return questions;
  };

  // ---------- AI Integration ----------

  const callAI = async (prompt, systemPrompt = '') => {
    if (!settings.apiKey && settings.apiProvider !== 'custom') {
      throw new Error('No API key configured. Set your AI provider API key in the extension settings.');
    }

    const provider = settings.apiProvider;
    let endpoint, headers, body;

    switch (provider) {
      case 'openai':
        endpoint = settings.apiEndpoint || 'https://api.openai.com/v1/chat/completions';
        headers = {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${settings.apiKey}`
        };
        body = JSON.stringify({
          model: settings.model || 'gpt-4o-mini',
          messages: [
            { role: 'system', content: systemPrompt || 'You are a helpful study assistant. Answer the question accurately and concisely, providing brief explanations for your answers.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.3,
          max_tokens: 1500
        });
        break;

      case 'anthropic':
        endpoint = settings.apiEndpoint || 'https://api.anthropic.com/v1/messages';
        headers = {
          'Content-Type': 'application/json',
          'x-api-key': settings.apiKey,
          'anthropic-version': '2023-06-01'
        };
        body = JSON.stringify({
          model: settings.model || 'claude-3-haiku-20240307',
          max_tokens: 1500,
          system: systemPrompt || 'You are a helpful study assistant.',
          messages: [{ role: 'user', content: prompt }]
        });
        break;

      case 'custom':
        endpoint = settings.apiEndpoint;
        if (!endpoint) throw new Error('Custom API endpoint not configured.');
        headers = {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { 'Authorization': `Bearer ${settings.apiKey}` } : {})
        };
        body = JSON.stringify({
          model: settings.model || 'gpt-4o-mini',
          messages: [
            { role: 'system', content: systemPrompt || 'You are a helpful study assistant.' },
            { role: 'user', content: prompt }
          ],
          temperature: 0.3
        });
        break;

      default:
        throw new Error(`Unknown AI provider: ${provider}`);
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`AI API error (${response.status}): ${errText || response.statusText}`);
    }

    const data = await response.json();

    // Parse response based on provider
    let content = '';
    if (provider === 'anthropic') {
      content = data.content?.[0]?.text || JSON.stringify(data);
    } else {
      content = data.choices?.[0]?.message?.content || JSON.stringify(data);
    }

    return content;
  };

  const buildQuestionPrompt = (questions) => {
    let prompt = 'I need help with the following quiz questions from my online course. ';
    prompt += 'Please provide the correct answer for each question with a brief explanation.\n\n';

    questions.forEach((q, i) => {
      prompt += `Question ${i + 1}: ${q.text}\n`;
      if (q.options.length > 0) {
        prompt += 'Options:\n';
        q.options.forEach((opt, j) => {
          prompt += `  ${String.fromCharCode(65 + j)}. ${opt.text}\n`;
        });
      }
      prompt += `Type: ${q.type}\n\n`;
    });

    prompt += 'Please respond in JSON format with the following structure:\n';
    prompt += '{\n  "answers": [\n    {\n      "questionIndex": 0,\n      "questionText": "...",\n';
    prompt += '      "answer": "The correct answer text or option letter",\n';
    prompt += '      "explanation": "Brief explanation",\n';
    prompt += '      "confidence": 0.95\n    }\n  ]\n}';

    return prompt;
  };

  const answerQuestions = async (questions) => {
    if (isProcessing) return [];
    isProcessing = true;

    try {
      const pageKeyStr = pageKey();
      const cached = answerCache.get(pageKeyStr) || {};

      // Check cache first
      const uncached = questions.filter(q => !cached[q.id]);
      
      if (uncached.length === 0) {
        // All cached
        return questions.map(q => ({
          ...q,
          answer: cached[q.id]?.answer || null,
          explanation: cached[q.id]?.explanation || null,
          confidence: cached[q.id]?.confidence || 0,
          answered: true,
          fromCache: true
        }));
      }

      // Ask AI for uncached questions
      const prompt = buildQuestionPrompt(uncached);
      const systemPrompt = `You are an expert course assistant. Answer each question accurately.
For each question, provide:
1. The correct answer (exact text or option letter)
2. A concise explanation
3. Your confidence level (0.0 to 1.0)

Respond ONLY with valid JSON.`;

      const response = await callAI(prompt, systemPrompt);

      // Parse JSON from response
      let jsonMatch = response.match(/\{[\s\S]*\}/);
      if (!jsonMatch) throw new Error('Could not parse AI response as JSON');
      
      const parsed = JSON.parse(jsonMatch[0]);
      const aiAnswers = parsed.answers || [];

      // Update cache
      for (const ans of aiAnswers) {
        const qIdx = ans.questionIndex;
        if (qIdx >= 0 && qIdx < uncached.length) {
          const q = uncached[qIdx];
          cached[q.id] = {
            answer: ans.answer,
            explanation: ans.explanation,
            confidence: ans.confidence || 0.7,
            timestamp: Date.now()
          };
        }
      }

      answerCache.set(pageKeyStr, cached);
      await saveHistory();

      // Merge AI answers with question data
      return questions.map((q, idx) => {
        const aiAns = aiAnswers.find(a => a.questionIndex === idx) || cached[q.id];
        return {
          ...q,
          answer: aiAns?.answer || cached[q.id]?.answer || null,
          explanation: aiAns?.explanation || cached[q.id]?.explanation || null,
          confidence: aiAns?.confidence || cached[q.id]?.confidence || 0,
          answered: !!(aiAns?.answer || cached[q.id]?.answer),
          fromCache: !uncached.includes(q)
        };
      });

    } catch (error) {
      console.warn('[Course Pace Helper] AI quiz error:', error.message);
      updatePanelStatus(`AI Error: ${error.message}`, 'error');
      return questions.map(q => ({ ...q, answered: false, error: error.message }));
    } finally {
      isProcessing = false;
    }
  };

  // ---------- UI Panel ----------

  const createQuizPanel = () => {
    if (quizPanel) return;

    quizPanel = document.createElement('div');
    quizPanel.className = 'cph-quiz-panel';
    quizPanel.dataset.collapsed = 'true';
    quizPanel.innerHTML = `
      <div class="cph-quiz-header">
        <span class="cph-quiz-title">Quiz AI</span>
        <span class="cph-quiz-status">Idle</span>
        <button class="cph-quiz-toggle" data-quiz-toggle aria-label="Toggle quiz panel">▼</button>
      </div>
      <div class="cph-quiz-body">
        <div class="cph-quiz-questions"></div>
        <div class="cph-quiz-actions">
          <button class="cph-quiz-btn" data-quiz-detect>Detect Questions</button>
          <button class="cph-quiz-btn cph-quiz-btn-primary" data-quiz-answer>Answer with AI</button>
        </div>
        <div class="cph-quiz-footer">
          <span class="cph-quiz-count">0 questions detected</span>
          <button class="cph-quiz-btn-small" data-quiz-settings>⚙</button>
        </div>
      </div>
    `;

    document.documentElement.appendChild(quizPanel);

    // Event listeners
    quizPanel.querySelector('[data-quiz-toggle]').addEventListener('click', () => {
      const collapsed = quizPanel.dataset.collapsed === 'true';
      quizPanel.dataset.collapsed = collapsed ? 'false' : 'true';
    });

    quizPanel.querySelector('[data-quiz-detect]').addEventListener('click', async () => {
      await scanAndRender();
    });

    quizPanel.querySelector('[data-quiz-answer]').addEventListener('click', async () => {
      await runAIAnswer();
    });

    quizPanel.querySelector('[data-quiz-settings]').addEventListener('click', () => {
      openSettingsModal();
    });
  };

  const updatePanelStatus = (text, type = 'info') => {
    if (!quizPanel) return;
    const status = quizPanel.querySelector('.cph-quiz-status');
    if (status) {
      status.textContent = text;
      status.className = 'cph-quiz-status';
      if (type === 'error') status.classList.add('cph-quiz-error');
      if (type === 'success') status.classList.add('cph-quiz-success');
      if (type === 'working') status.classList.add('cph-quiz-working');
    }
  };

  const renderQuestions = (questions) => {
    if (!quizPanel) return;
    const container = quizPanel.querySelector('.cph-quiz-questions');
    const countEl = quizPanel.querySelector('.cph-quiz-count');
    
    container.innerHTML = '';
    
    if (questions.length === 0) {
      container.innerHTML = '<div class="cph-quiz-empty">No questions detected. Click "Detect Questions" or navigate to a quiz page.</div>';
      if (countEl) countEl.textContent = '0 questions detected';
      return;
    }

    if (countEl) countEl.textContent = `${questions.length} question(s) detected`;

    questions.forEach((q, i) => {
      const card = document.createElement('div');
      card.className = 'cph-quiz-card';
      
      const confidenceColor = q.confidence >= 0.8 ? '#16a34a' : q.confidence >= 0.6 ? '#ca8a04' : '#dc2626';
      const confidenceLabel = q.confidence >= 0.8 ? 'High' : q.confidence >= 0.6 ? 'Medium' : 'Low';

      card.innerHTML = `
        <div class="cph-quiz-q-num">Q${i + 1}</div>
        <div class="cph-quiz-q-text">${escapeHtml(q.text)}</div>
        ${q.options.length > 0 ? `
          <div class="cph-quiz-options">
            ${q.options.map((opt, j) => `
              <div class="cph-quiz-option ${opt.text === q.answer ? 'cph-quiz-option-correct' : ''}">
                <span class="cph-quiz-opt-letter">${String.fromCharCode(65 + j)}</span>
                <span class="cph-quiz-opt-text">${escapeHtml(opt.text)}</span>
                ${opt.text === q.answer ? '<span class="cph-quiz-check">✓</span>' : ''}
              </div>
            `).join('')}
          </div>
        ` : ''}
        ${q.answer ? `
          <div class="cph-quiz-answer">
            <span class="cph-quiz-answer-label">Answer:</span>
            <span class="cph-quiz-answer-text">${escapeHtml(q.answer)}</span>
            <span class="cph-quiz-confidence" style="color:${confidenceColor}">${confidenceLabel} (${(q.confidence * 100).toFixed(0)}%)</span>
          </div>
        ` : ''}
        ${q.explanation ? `
          <div class="cph-quiz-explanation">
            <span class="cph-quiz-explanation-label">Why:</span>
            <span>${escapeHtml(q.explanation)}</span>
          </div>
        ` : ''}
        ${q.error ? `<div class="cph-quiz-error-msg">${escapeHtml(q.error)}</div>` : ''}
      `;

      container.appendChild(card);
    });
  };

  const escapeHtml = (str) => {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  };

  // ---------- Main Actions ----------

  const scanAndRender = async () => {
    if (!quizPanel) createQuizPanel();
    
    updatePanelStatus('Scanning...', 'working');
    
    // Reset processed set periodically to re-scan
    if (processedQuestions.size > 50) {
      processedQuestions = new WeakSet();
    }

    detectedQuestions = extractQuestions();
    renderQuestions(detectedQuestions);
    
    updatePanelStatus(`${detectedQuestions.length} questions found`, 
      detectedQuestions.length > 0 ? 'success' : 'info');
  };

  const runAIAnswer = async () => {
    if (detectedQuestions.length === 0) {
      await scanAndRender();
    }

    if (detectedQuestions.length === 0) {
      updatePanelStatus('No questions to answer', 'error');
      return;
    }

    if (!settings.apiKey && settings.apiProvider !== 'custom') {
      updatePanelStatus('API key required', 'error');
      openSettingsModal();
      return;
    }

    updatePanelStatus(`Answering ${detectedQuestions.length} questions...`, 'working');
    
    const answered = await answerQuestions(detectedQuestions);
    detectedQuestions = answered;
    renderQuestions(detectedQuestions);

    const answeredCount = answered.filter(q => q.answered).length;
    const avgConfidence = answered.filter(q => q.answered).reduce((acc, q) => acc + (q.confidence || 0), 0) / Math.max(1, answeredCount);
    
    updatePanelStatus(`${answeredCount}/${detectedQuestions.length} answered (${(avgConfidence * 100).toFixed(0)}% conf)`, 'success');
  };

  // ---------- Settings Modal ----------

  const openSettingsModal = () => {
    const overlay = document.createElement('div');
    overlay.className = 'cph-quiz-overlay';
    overlay.innerHTML = `
      <div class="cph-quiz-modal">
        <h3>AI Quiz Settings</h3>
        <div class="cph-quiz-modal-body">
          <label class="cph-quiz-modal-label">
            <span>AI Provider</span>
            <select id="quizAiProvider">
              <option value="openai" ${settings.apiProvider === 'openai' ? 'selected' : ''}>OpenAI</option>
              <option value="anthropic" ${settings.apiProvider === 'anthropic' ? 'selected' : ''}>Anthropic</option>
              <option value="custom" ${settings.apiProvider === 'custom' ? 'selected' : ''}>Custom (OpenAI-compatible)</option>
            </select>
          </label>
          <label class="cph-quiz-modal-label">
            <span>API Key</span>
            <input type="password" id="quizApiKey" value="${settings.apiKey || ''}" placeholder="sk-..." />
          </label>
          <label class="cph-quiz-modal-label">
            <span>Model</span>
            <input type="text" id="quizAiModel" value="${settings.model || 'gpt-4o-mini'}" placeholder="gpt-4o-mini" />
          </label>
          <label class="cph-quiz-modal-label" id="customEndpointLabel" style="${settings.apiProvider === 'custom' ? '' : 'display:none'}">
            <span>Custom Endpoint</span>
            <input type="url" id="quizApiEndpoint" value="${settings.apiEndpoint || ''}" placeholder="https://api.example.com/v1/chat/completions" />
          </label>
          <label class="cph-quiz-modal-label cph-quiz-modal-check">
            <input type="checkbox" id="quizAutoDetect" ${settings.autoDetect ? 'checked' : ''} />
            <span>Auto-detect quizzes on page load</span>
          </label>
          <p class="cph-quiz-modal-note">Your API key is stored locally in your browser. It is only sent to the AI provider you select.</p>
        </div>
        <div class="cph-quiz-modal-actions">
          <button class="cph-quiz-btn" id="quizSettingsCancel">Cancel</button>
          <button class="cph-quiz-btn cph-quiz-btn-primary" id="quizSettingsSave">Save</button>
        </div>
      </div>
    `;

    document.documentElement.appendChild(overlay);

    overlay.querySelector('#quizAiProvider').addEventListener('change', (e) => {
      const endpointLabel = overlay.querySelector('#customEndpointLabel');
      endpointLabel.style.display = e.target.value === 'custom' ? '' : 'none';
    });

    overlay.querySelector('#quizSettingsCancel').addEventListener('click', () => overlay.remove());
    overlay.querySelector('#quizSettingsSave').addEventListener('click', async () => {
      settings.apiProvider = overlay.querySelector('#quizAiProvider').value;
      settings.apiKey = overlay.querySelector('#quizApiKey').value;
      settings.model = overlay.querySelector('#quizAiModel').value;
      settings.apiEndpoint = overlay.querySelector('#quizApiEndpoint').value;
      settings.autoDetect = overlay.querySelector('#quizAutoDetect').checked;
      
      await saveSettings();
      overlay.remove();
      updatePanelStatus('Settings saved', 'success');
    });

    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) overlay.remove();
    });
  };

  // ---------- Auto-detect on page load ----------

  const autoDetect = async () => {
    await loadSettings();
    await loadHistory();
    currentPageKey = pageKey();

    if (!settings.autoDetect) return;

    // Wait for page to fully render
    await sleep(3000);

    const containers = findQuizContainers();
    if (containers.length > 0) {
      createQuizPanel();
      await scanAndRender();
    }
  };

  // ---------- Start watching for dynamic quiz content ----------

  const startQuizObserver = () => {
    if (quizObserver) return;

    quizObserver = new MutationObserver(async (mutations) => {
      // Only scan if there are added nodes that might be quiz content
      const hasNewContent = mutations.some(m => 
        m.addedNodes.length > 0 && 
        [...m.addedNodes].some(n => 
          n.nodeType === 1 && (
            n.matches?.('[class*="quiz"], [class*="Quiz"], [data-test]') ||
            n.querySelector?.('[class*="quiz"], [class*="Quiz"], [data-test]')
          )
        )
      );

      if (hasNewContent && settings.autoDetect) {
        // Debounce: wait for DOM to settle
        clearTimeout(window._quizDetectTimer);
        window._quizDetectTimer = setTimeout(() => {
          scanAndRender();
        }, 1500);
      }
    });

    quizObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
  };

  // ---------- Message handling ----------

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message?.type?.startsWith('CPH_QUIZ_')) return false;

    const reply = (promise) => {
      promise.then(sendResponse).catch((error) => {
        sendResponse({ ok: false, error: error?.message || 'Unknown error' });
      });
      return true;
    };

    if (message.type === 'CPH_QUIZ_SCAN') {
      return reply((async () => {
        await scanAndRender();
        return { ok: true, count: detectedQuestions.length, questions: detectedQuestions.map(q => ({ id: q.id, text: q.text, type: q.type })) };
      })());
    }

    if (message.type === 'CPH_QUIZ_ANSWER') {
      return reply((async () => {
        await runAIAnswer();
        return {
          ok: true,
          answered: detectedQuestions.filter(q => q.answered).length,
          total: detectedQuestions.length,
          questions: detectedQuestions.map(q => ({
            id: q.id,
            text: q.text,
            answer: q.answer,
            explanation: q.explanation,
            confidence: q.confidence,
            answered: q.answered
          }))
        };
      })());
    }

    if (message.type === 'CPH_QUIZ_STATUS') {
      return reply((async () => {
        return {
          ok: true,
          enabled: settings.aiEnabled,
          questionCount: detectedQuestions.length,
          answeredCount: detectedQuestions.filter(q => q.answered).length,
          hasApiKey: !!settings.apiKey,
          provider: settings.apiProvider,
          model: settings.model
        };
      })());
    }

    if (message.type === 'CPH_QUIZ_SETTINGS') {
      return reply((async () => {
        if (message.settings) {
          settings = { ...settings, ...message.settings };
          await saveSettings();
        }
        return { ok: true, settings };
      })());
    }

    return false;
  });

  // ---------- Boot ----------

  const boot = async () => {
    await loadSettings();

    // Create quiz panel if AI is enabled
    if (settings.aiEnabled) {
      createQuizPanel();
    }

    // Start observing for dynamic content
    startQuizObserver();

    // Auto-detect quizzes on page load
    await autoDetect();

    console.log('[Course Pace Helper] Quiz AI module loaded');
  };

  boot().catch(err => console.warn('[Course Pace Helper] Quiz AI boot error:', err.message));
})();
