# pi-flashcards

A [Pi coding agent](https://github.com/badlogic/pi-mono) extension that generates flashcards from your coding conversations to help you learn and retain key information.

![pi-flashcards demo](./pi-flashcards.png)

With this extension, you can run `/flashcards` after a coding session and the agent will analyze the conversation to create study cards covering key concepts, code patterns, decisions, and gotchas discussed.

## Installation

Copy the extension to your Pi extensions directory:

```bash
mkdir -p ~/.pi/agent/extensions/pi-flashcards
curl -o ~/.pi/agent/extensions/pi-flashcards/index.ts \
  https://raw.githubusercontent.com/andresaraujo/pi-flashcards/main/index.ts
```

Or clone the repo:

```bash
git clone https://github.com/andresaraujo/pi-flashcards ~/.pi/agent/extensions/pi-flashcards
```

Restart Pi to load the extension.

### Verify Installation

After restarting Pi, the `/flashcards` command should be available. Type `/flashcards` and press Enter to confirm.

### Updating

If you used curl:

```bash
curl -o ~/.pi/agent/extensions/pi-flashcards/index.ts \
  https://raw.githubusercontent.com/andresaraujo/pi-flashcards/main/index.ts
```

If you cloned:

```bash
cd ~/.pi/agent/extensions/pi-flashcards && git pull
```

Restart Pi after updating.

## Usage

Run the `/flashcards` command in Pi to generate flashcards from your current conversation:

```
/flashcards
```

The extension analyzes your conversation and creates 3-10 flashcards focusing on:

- Key concepts explained
- Important code patterns or techniques
- Decisions made and their rationale
- Commands or APIs used
- Common pitfalls or gotchas mentioned

Generated flashcards are cached in memory. Running `/flashcards` again will offer to view cached cards or regenerate.

## Flashcard Viewer

The interactive viewer supports the following keybindings:

| Key | Action |
|-----|--------|
| `Enter` | Reveal answer / Next card (when revealed) |
| `←` / `→` or `h` / `l` | Navigate between cards |
| `y` | Copy all flashcards to clipboard (as markdown) |
| `e` | Open flashcards in external editor (`$EDITOR`) |
| `Escape` / `q` | Exit viewer |

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PI_FLASHCARD_MODEL` | Override the model used for generation (format: `provider/model`) | `google-gemini-cli/gemini-3-flash-preview` |

### Examples

```bash
# Use OpenAI GPT-4o-mini
PI_FLASHCARD_MODEL=openai/gpt-4o-mini pi

# Use Google Gemini
PI_FLASHCARD_MODEL=google/gemini-2.5-flash pi
```

## Features

- **Smart caching**: Generated flashcards are cached in memory, with the option to regenerate
- **Clipboard support**: Copy all flashcards as markdown with `y`
- **External editor**: Open flashcards in your preferred editor with `e`
- **Cross-platform**: Works on macOS, Linux (X11 and Wayland), and Windows

## Requirements

- [Pi coding agent](https://github.com/badlogic/pi-mono)
- API key for the configured model provider

## License

MIT
