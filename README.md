# CleanMyLinkedIn

A Chrome extension that scores LinkedIn posts for content quality and filters out low-signal noise.

## Features

- **Signal Scoring** — Each post gets a 0-100 quality score based on content analysis
- **Smart Filtering** — Dim, collapse, or hide posts below your threshold
- **Category Detection** — Identifies job announcements, certificates, and milestones
- **Category Filters** — Toggle visibility for specific post types
- **TL;DR Summaries** — One-click summaries of long posts
- **Learning System** — Adapts to your preferences based on feedback
- **Rate Limiting** — Pause/resume scoring to manage API usage

## How It Works

### Local Heuristics (No API Required)
Detects common low-signal patterns:
- Broetry format (single-line sentences)
- Emoji spam
- Engagement bait ("Agree?", "Thoughts?")
- Generic platitudes
- Template announcements
- Repetitive phrasing

### Gemini API (Optional)
Deeper content analysis with Google's Gemini 2.0 Flash for:
- Context-aware quality assessment
- Novel insight detection
- Authenticity scoring

### Adaptive Learning
The extension learns from your feedback:
- 👍 on posts you like → boosts similar content
- 👎 on misscored posts → adjusts future predictions
- Patterns older than 14 days automatically decay

## Installation

1. Clone this repository
2. Open `chrome://extensions`
3. Enable "Developer mode"
4. Click "Load unpacked"
5. Select the `cleanmylinkedin` folder

## Configuration

**Popup Controls:**
- Enable/disable extension
- Adjust signal threshold (0-100)
- Choose filter mode (Dim / Collapse / Hide)
- Toggle category filters
- Pause/resume scoring

**Settings Page:**
- Add Gemini API key (optional, free tier available)
- Configure posts per batch before pause

## Get API Key (Optional)

1. Visit [Google AI Studio](https://aistudio.google.com/apikey)
2. Create a free API key
3. Paste in extension settings

The extension works without an API key using local heuristics only.

## Tech Stack

- Manifest V3
- Chrome Storage API
- Gemini 2.0 Flash API
- Vanilla JS (no dependencies)

## Privacy

- All analysis happens client-side
- API calls only to Google (if key provided)
- No data collection or external tracking
- API key stored locally, never shared

## License

MIT