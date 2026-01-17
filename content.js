let settings = {
    enabled: true,
    threshold: 40,
    filterMode: 'dim',
    showReasons: true,
    postsPerBatch: 10,
    hideJobAnnouncements: false,
    hideCertificates: false,
    hideMilestones: false
};

let processedPosts = new Set();
let observer = null;
let postsInSession = 0;
let isPaused = false;

init();

async function init() {
    console.log('[CleanMyLinkedIn] Content script loaded');

    try {
        const response = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
        if (response) {
            settings = { ...settings, ...response };
        }
    } catch (e) {
        console.log('[CleanMyLinkedIn] Settings fetch failed, using defaults');
    }

    if (settings.enabled) {
        setTimeout(() => {
            startObserving();
            processVisiblePosts();
        }, 3000);
    }

    chrome.storage.onChanged.addListener((changes) => {
        for (const key in changes) {
            settings[key] = changes[key].newValue;
        }

        if (changes.enabled) {
            if (settings.enabled) {
                startObserving();
                processVisiblePosts();
            } else {
                stopObserving();
                removeAllInjectedUI();
            }
        }

        if (changes.threshold || changes.filterMode) {
            applyFiltering();
        }
    });

    chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'TRIGGER_CLEAN') {
            applyFiltering();
        }
        if (message.type === 'PAUSE_SCORING') {
            isPaused = true;
            showToast('Scoring paused');
        }
        if (message.type === 'RESUME_SCORING') {
            isPaused = false;
            postsInSession = 0;
            processVisiblePosts();
            showToast('Scoring resumed');
        }
    });
}

function startObserving() {
    if (observer) return;

    observer = new MutationObserver((mutations) => {
        let hasNewNodes = false;
        mutations.forEach(mutation => {
            if (mutation.addedNodes.length > 0) hasNewNodes = true;
        });
        if (hasNewNodes && !isPaused) {
            processVisiblePosts();
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });
}

function stopObserving() {
    if (observer) {
        observer.disconnect();
        observer = null;
    }
}

function getPostElements() {
    const posts = document.querySelectorAll('[role="listitem"]');
    const feedPosts = Array.from(posts).filter(p => {
        return p.querySelector('[data-view-name="feed-commentary"]') ||
            p.querySelector('[data-view-name="feed-full-update"]');
    });
    console.log(`[CleanMyLinkedIn] Found ${feedPosts.length} feed posts`);
    return feedPosts;
}

function getPostId(postElement) {
    const componentKey = postElement.getAttribute('componentkey');
    if (componentKey) return componentKey;

    const viewScope = postElement.querySelector('[data-view-tracking-scope]');
    if (viewScope) {
        const scope = viewScope.getAttribute('data-view-tracking-scope');
        if (scope) {
            try {
                const parsed = JSON.parse(scope);
                if (parsed[0]?.contentTrackingId) return parsed[0].contentTrackingId;
            } catch (e) { }
        }
    }

    const text = postElement.textContent || '';
    const hash = text.slice(0, 100).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    return `post-${hash}`;
}

function getPostText(postElement) {
    const commentary = postElement.querySelector('[data-view-name="feed-commentary"]');
    if (commentary) {
        const textBox = commentary.querySelector('[data-testid="expandable-text-box"]');
        if (textBox && textBox.innerText.trim().length > 20) {
            return textBox.innerText;
        }
        if (commentary.innerText.trim().length > 20) {
            return commentary.innerText;
        }
    }

    const spans = postElement.querySelectorAll('span[tabindex="-1"]');
    for (const span of spans) {
        if (span.innerText && span.innerText.length > 50) {
            return span.innerText;
        }
    }

    return '';
}

function detectPostCategory(text) {
    const lowerText = text.toLowerCase();

    const hasCompanyContext = /\b(at|@)\s+[A-Z][a-zA-Z]+(\s+(Inc|LLC|Ltd|Corp|Technologies|Solutions|Private|Pvt))?/i.test(text);
    const hasJobTitle = /(intern|developer|engineer|analyst|manager|associate|consultant|specialist)\b/i.test(text);

    const jobPatterns = [
        /excited to (start|join|begin) (my|as|at)/i,
        /new (position|role|job) (at|as)/i,
        /joining .+? as (a|an)?\s*(software|intern|developer|engineer|analyst)/i,
        /starting (my|as) .*(intern|role|position|journey at)/i,
        /i('m| am) joining .+? as/i,
        /thrilled to (start|join) .+? as/i,
        /offer (letter|accepted)/i,
        /got (the job|hired|selected) at/i,
        /internship at .+/i,
        /(software|data|ml|ai|frontend|backend|full.?stack) (developer|engineer|intern) at/i
    ];

    const isJobPost = jobPatterns.some(p => p.test(lowerText)) && (hasCompanyContext || hasJobTitle);

    const certPatterns = [
        /complet(ed|ion) .*cert/i,
        /obtain(ed)? .*cert/i,
        /certified in/i,
        /passed .*(exam|certification)/i,
        /earned .*cert/i,
        /aws certified|azure certified|google certified/i,
        /certification achieved/i,
        /new certification/i,
        /badge earned/i
    ];

    const milestonePatterns = [
        /(\d+) years? at/i,
        /work anniversary/i,
        /(\d+)(st|nd|rd|th) anniversary/i,
        /celebrating .* years/i,
        /milestone/i
    ];

    if (isJobPost) {
        return { type: 'job', label: 'JOB', color: '#ffdd00' };
    }

    for (const pattern of certPatterns) {
        if (pattern.test(lowerText)) return { type: 'cert', label: 'CERT', color: '#ffdd00' };
    }

    for (const pattern of milestonePatterns) {
        if (pattern.test(lowerText)) return { type: 'milestone', label: 'MILESTONE', color: '#ffdd00' };
    }

    return null;
}

function shouldHideByCategory(category) {
    if (!category) return false;
    if (category.type === 'job' && settings.hideJobAnnouncements) return true;
    if (category.type === 'cert' && settings.hideCertificates) return true;
    if (category.type === 'milestone' && settings.hideMilestones) return true;
    return false;
}

function showPauseOverlay() {
    const existing = document.querySelector('.cmli-pause-overlay');
    if (existing) return;

    const overlay = document.createElement('div');
    overlay.className = 'cmli-pause-overlay';
    overlay.innerHTML = `
        <div class="cmli-pause-content">
            <div class="cmli-pause-icon">⚡</div>
            <div class="cmli-pause-title">Scored ${settings.postsPerBatch} posts</div>
            <div class="cmli-pause-subtitle">Pausing to save API calls</div>
            <button class="cmli-continue-btn">▶ Continue Scoring</button>
            <button class="cmli-stop-btn">Stop for now</button>
        </div>
    `;

    document.body.appendChild(overlay);

    overlay.querySelector('.cmli-continue-btn').onclick = () => {
        isPaused = false;
        postsInSession = 0;
        overlay.remove();
        processVisiblePosts();
    };

    overlay.querySelector('.cmli-stop-btn').onclick = () => {
        overlay.remove();
        showToast('Scoring paused');
    };
}

async function processVisiblePosts() {
    if (!settings.enabled || isPaused) return;

    const posts = getPostElements();

    for (const post of posts) {
        if (isPaused) break;

        const postId = getPostId(post);

        if (processedPosts.has(postId)) continue;
        processedPosts.add(postId);

        const text = getPostText(post);

        if (text.length < 50) continue;

        const category = detectPostCategory(text);

        if (shouldHideByCategory(category)) {
            post.classList.add('cmli-hidden');
            continue;
        }

        postsInSession++;

        if (postsInSession >= settings.postsPerBatch) {
            isPaused = true;
            showPauseOverlay();
            break;
        }

        injectLoadingUI(post, postId);

        try {
            const result = await chrome.runtime.sendMessage({
                type: 'SCORE_POST',
                postId: postId,
                text: text
            });

            if (result && !result.error) {
                console.log(`[CleanMyLinkedIn] Scored: ${result.score}`);
                updatePostUI(post, postId, result, text, category);
                applyPostFiltering(post, result.score, category);

                chrome.runtime.sendMessage({
                    type: 'TRACK_POST',
                    text: text,
                    score: result.score
                });
            } else {
                removeLoadingUI(postId);
            }
        } catch (err) {
            console.error('[CleanMyLinkedIn] Error:', err);
            removeLoadingUI(postId);
        }
    }
}

function injectLoadingUI(post, postId) {
    const existingBadge = post.querySelector('.cmli-badge');
    if (existingBadge) return;

    const badge = document.createElement('div');
    badge.className = 'cmli-badge cmli-loading cmli-badge-top';
    badge.setAttribute('data-post-id', postId);
    badge.innerHTML = '<span class="cmli-spinner"></span>';

    post.style.position = 'relative';
    post.insertBefore(badge, post.firstChild);
}

function removeLoadingUI(postId) {
    const badge = document.querySelector(`.cmli-badge[data-post-id="${postId}"]`);
    if (badge) badge.remove();
}

function updatePostUI(post, postId, result, text, category) {
    const existingBadge = post.querySelector(`.cmli-badge[data-post-id="${postId}"]`);
    if (existingBadge) {
        existingBadge.remove();
    }

    const badge = document.createElement('div');
    badge.className = `cmli-badge cmli-badge-top cmli-signal-${getScoreCategory(result.score)}`;
    badge.setAttribute('data-post-id', postId);
    badge.setAttribute('data-score', result.score);
    if (category) badge.setAttribute('data-category', category.type);

    const label = result.score >= 70 ? '✓' : result.score >= 40 ? '~' : '✗';

    let categoryHtml = '';
    if (category) {
        categoryHtml = `<span class="cmli-category">${category.label}</span>`;
    }

    badge.innerHTML = `
        <div class="cmli-feedback-btns">
            <button class="cmli-feedback-btn" data-feedback="good" title="Good score">👍</button>
            <button class="cmli-feedback-btn" data-feedback="bad" title="Bad score">👎</button>
        </div>
        <span class="cmli-score">${result.score}</span>
        <span class="cmli-label">${label}</span>
        ${categoryHtml}
        ${result.isLocal ? '<span class="cmli-local-tag">LOCAL</span>' : ''}
    `;

    badge.querySelectorAll('.cmli-feedback-btn').forEach(btn => {
        btn.onclick = (e) => {
            e.stopPropagation();
            const feedback = btn.dataset.feedback;
            handleFeedback(postId, text, result.score, feedback, btn, badge);
        };
    });

    if (settings.showReasons && result.reasons && result.reasons.length > 0) {
        const tooltip = document.createElement('div');
        tooltip.className = 'cmli-tooltip';
        tooltip.innerHTML = `
            <div class="cmli-tooltip-title">Signal: ${result.score}/100</div>
            <div class="cmli-tooltip-subtitle">${getScoreDescription(result.score)}</div>
            ${category ? `<div class="cmli-tooltip-category">Type: ${category.label}</div>` : ''}
            <div class="cmli-tooltip-reasons">
                ${result.reasons.map(r => `<div class="cmli-reason">> ${r}</div>`).join('')}
            </div>
            ${result.isLocal ? '<div class="cmli-tooltip-note">// Local analysis only</div>' : ''}
        `;
        badge.appendChild(tooltip);
    }

    post.style.position = 'relative';
    post.insertBefore(badge, post.firstChild);

    injectActionButtons(post, postId, text, result.score);
}

function handleFeedback(postId, text, score, feedback, btn, badge) {
    badge.querySelectorAll('.cmli-feedback-btn').forEach(b => {
        b.classList.remove('active-good', 'active-bad');
    });

    if (feedback === 'good') {
        btn.classList.add('active-good');
    } else {
        btn.classList.add('active-bad');
    }

    chrome.runtime.sendMessage({
        type: 'USER_FEEDBACK',
        postId: postId,
        text: text,
        score: score,
        feedback: feedback
    });

    showToast(feedback === 'good' ? 'Marked as good' : 'Marked as misscored');
}

function getScoreDescription(score) {
    if (score >= 70) return 'High signal content';
    if (score >= 40) return 'Average quality';
    return 'Low signal / noise';
}

function injectActionButtons(post, postId, text, score) {
    const existingActions = post.querySelector('.cmli-actions');
    if (existingActions) return;

    const actionsContainer = document.createElement('div');
    actionsContainer.className = 'cmli-actions';
    actionsContainer.setAttribute('data-post-id', postId);

    const summarizeBtn = document.createElement('button');
    summarizeBtn.className = 'cmli-btn cmli-btn-summarize';
    summarizeBtn.textContent = 'TL;DR';
    summarizeBtn.onclick = async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await showSummary(post, postId, text);
    };

    actionsContainer.appendChild(summarizeBtn);

    const commentary = post.querySelector('[data-view-name="feed-commentary"]');
    if (commentary && commentary.parentNode) {
        commentary.parentNode.insertBefore(actionsContainer, commentary.nextSibling);
    } else {
        post.appendChild(actionsContainer);
    }
}

async function showSummary(post, postId, text) {
    const existingSummary = post.querySelector('.cmli-summary');
    if (existingSummary) {
        existingSummary.remove();
        return;
    }

    const summaryBox = document.createElement('div');
    summaryBox.className = 'cmli-summary cmli-loading';
    summaryBox.innerHTML = '<span class="cmli-spinner"></span> Generating summary...';

    const commentary = post.querySelector('[data-view-name="feed-commentary"]');
    if (commentary && commentary.parentNode) {
        commentary.parentNode.insertBefore(summaryBox, commentary.nextSibling);
    } else {
        post.appendChild(summaryBox);
    }

    try {
        const result = await chrome.runtime.sendMessage({
            type: 'SUMMARIZE_POST',
            text: text
        });

        summaryBox.classList.remove('cmli-loading');
        if (result && result.summary) {
            summaryBox.innerHTML = `
                <div class="cmli-summary-header">
                    <span>⚡ Summary</span>
                    <button class="cmli-summary-close">×</button>
                </div>
                <div class="cmli-summary-text">${result.summary}</div>
            `;
        } else {
            summaryBox.innerHTML = `
                <div class="cmli-summary-header">
                    <span>⚡ Summary</span>
                    <button class="cmli-summary-close">×</button>
                </div>
                <div class="cmli-summary-text">${text.length > 200 ? text.slice(0, 200) + '...' : text}</div>
            `;
        }

        summaryBox.querySelector('.cmli-summary-close').onclick = () => summaryBox.remove();
    } catch (err) {
        summaryBox.remove();
    }
}

function applyPostFiltering(post, score, category) {
    if (shouldHideByCategory(category)) {
        post.classList.add('cmli-hidden');
        return;
    }

    if (score >= settings.threshold) {
        post.classList.remove('cmli-dimmed', 'cmli-collapsed');
        return;
    }

    if (settings.filterMode === 'dim') {
        post.classList.add('cmli-dimmed');
        post.classList.remove('cmli-collapsed');
    } else if (settings.filterMode === 'collapse') {
        collapsePost(post, getPostId(post), score, category);
    } else if (settings.filterMode === 'hide') {
        post.classList.add('cmli-hidden');
    }
}

function collapsePost(post, postId, score, category) {
    if (post.classList.contains('cmli-collapsed')) return;

    post.classList.add('cmli-collapsed');

    const existingPlaceholder = document.querySelector(`.cmli-placeholder[data-post-id="${postId}"]`);
    if (existingPlaceholder) return;

    const categoryText = category ? ` // ${category.label}` : '';

    const placeholder = document.createElement('div');
    placeholder.className = 'cmli-placeholder';
    placeholder.setAttribute('data-post-id', postId);
    placeholder.innerHTML = `
        <div class="cmli-placeholder-content">
            <span class="cmli-placeholder-icon">📉</span>
            <span class="cmli-placeholder-text">Low signal [${score}]${categoryText}</span>
        </div>
        <button class="cmli-btn-expand">Expand</button>
    `;

    placeholder.querySelector('.cmli-btn-expand').onclick = () => {
        post.classList.remove('cmli-collapsed');
        placeholder.remove();
    };

    post.parentNode.insertBefore(placeholder, post);
}

function applyFiltering() {
    const posts = getPostElements();
    let filteredCount = 0;

    posts.forEach(post => {
        const badge = post.querySelector('.cmli-badge');
        if (!badge) return;

        const score = parseInt(badge.getAttribute('data-score'), 10);
        const categoryType = badge.getAttribute('data-category');
        const category = categoryType ? { type: categoryType } : null;

        if (isNaN(score)) return;

        post.classList.remove('cmli-dimmed', 'cmli-collapsed', 'cmli-hidden');
        const placeholder = document.querySelector(`.cmli-placeholder[data-post-id="${getPostId(post)}"]`);
        if (placeholder) placeholder.remove();

        if (shouldHideByCategory(category)) {
            post.classList.add('cmli-hidden');
            filteredCount++;
        } else if (score < settings.threshold) {
            applyPostFiltering(post, score, category);
            filteredCount++;
        }
    });

    if (filteredCount > 0) {
        showToast(`Filtered ${filteredCount} posts`);
    }
}

function showToast(message) {
    const existing = document.querySelector('.cmli-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'cmli-toast';
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add('cmli-toast-visible'), 10);
    setTimeout(() => {
        toast.classList.remove('cmli-toast-visible');
        setTimeout(() => toast.remove(), 300);
    }, 2500);
}

function removeAllInjectedUI() {
    document.querySelectorAll('.cmli-badge, .cmli-actions, .cmli-summary, .cmli-placeholder, .cmli-pause-overlay').forEach(el => el.remove());
    document.querySelectorAll('.cmli-dimmed, .cmli-collapsed, .cmli-hidden').forEach(el => {
        el.classList.remove('cmli-dimmed', 'cmli-collapsed', 'cmli-hidden');
    });
    processedPosts.clear();
}

function getScoreCategory(score) {
    if (score >= 70) return 'high';
    if (score >= 40) return 'medium';
    return 'low';
}
