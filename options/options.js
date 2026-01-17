document.addEventListener('DOMContentLoaded', async () => {
    const apiKeyInput = document.getElementById('apiKey');
    const saveKeyBtn = document.getElementById('saveKey');
    const testKeyBtn = document.getElementById('testKey');
    const keyMessage = document.getElementById('keyMessage');
    const postsPerBatchInput = document.getElementById('postsPerBatch');
    const saveRateBtn = document.getElementById('saveRate');
    const rateMessage = document.getElementById('rateMessage');

    const settings = await chrome.storage.local.get(['apiKey', 'postsPerBatch']);

    if (settings.apiKey) {
        apiKeyInput.value = settings.apiKey;
    }

    postsPerBatchInput.value = settings.postsPerBatch || 10;

    saveKeyBtn.addEventListener('click', async () => {
        const key = apiKeyInput.value.trim();

        if (!key) {
            await chrome.storage.local.remove('apiKey');
            showMessage(keyMessage, 'API key removed', 'success');
            return;
        }

        await chrome.storage.local.set({ apiKey: key });
        showMessage(keyMessage, 'API key saved', 'success');
    });

    testKeyBtn.addEventListener('click', async () => {
        const key = apiKeyInput.value.trim();

        if (!key) {
            showMessage(keyMessage, 'Enter an API key first', 'error');
            return;
        }

        testKeyBtn.textContent = 'Testing...';
        testKeyBtn.disabled = true;

        try {
            const response = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${key}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{
                            parts: [{ text: 'Reply with "ok"' }]
                        }]
                    })
                }
            );

            if (response.ok) {
                showMessage(keyMessage, '> Connection successful', 'success');
            } else {
                const data = await response.json();
                showMessage(keyMessage, `> Error: ${data.error?.message || 'Unknown'}`, 'error');
            }
        } catch (err) {
            showMessage(keyMessage, '> Connection failed', 'error');
        }

        testKeyBtn.textContent = 'Test';
        testKeyBtn.disabled = false;
    });

    saveRateBtn.addEventListener('click', async () => {
        await chrome.storage.local.set({
            postsPerBatch: parseInt(postsPerBatchInput.value, 10) || 10
        });
        showMessage(rateMessage, 'Settings saved', 'success');
    });

    function showMessage(el, text, type) {
        el.textContent = text;
        el.className = `message ${type}`;
        setTimeout(() => {
            el.className = 'message';
        }, 4000);
    }
});
