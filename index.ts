/**
 * Flashcards Extension
 *
 * Generates flashcards from the current conversation context to help users
 * learn and retain key information from their coding sessions.
 *
 * Usage:
 *   /flashcards - Generate and display flashcards from current conversation
 *
 * Environment Variables:
 *   PI_FLASHCARD_MODEL - Override the default model (format: "provider/model")
 *                        Default: google-gemini-cli/gemini-3-flash-preview
 *
 * Examples:
 *   PI_FLASHCARD_MODEL=openai/gpt-4o-mini pi -e flashcards.ts
 *   PI_FLASHCARD_MODEL=google/gemini-2.5-flash pi -e flashcards.ts
 *
 * Keybindings:
 *   Enter      - Reveal answer / Next card (when revealed)
 *   ←/→ or h/l - Navigate between cards
 *   y          - Copy all flashcards to clipboard (as markdown)
 *   e          - Open flashcards in external editor ($EDITOR) for viewing/editing
 *   Escape/q   - Exit viewer
 */

import { execSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { complete } from "@mariozechner/pi-ai";
import type { ExtensionAPI, SessionEntry, Theme } from "@mariozechner/pi-coding-agent";
import { BorderedLoader, convertToLlm, serializeConversation } from "@mariozechner/pi-coding-agent";
import { type Component, Key, matchesKey, type TUI, truncateToWidth } from "@mariozechner/pi-tui";

// ============================================================================
// Types
// ============================================================================

interface Flashcard {
	q: string;
	a: string;
}

interface FlashcardCache {
	cards: Flashcard[];
	timestamp: number;
}

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_MODEL = "google-gemini-cli/gemini-3-flash-preview";

const SYSTEM_PROMPT = `You are a flashcard generator for coding sessions. Given a conversation, extract the most useful information and create flashcards.

Focus on:
- Key concepts explained
- Important code patterns or techniques
- Decisions made and their rationale
- Commands or APIs used
- Common pitfalls or gotchas mentioned

Output format (JSON array):
[
  { "q": "Question text", "a": "Answer text" },
  { "q": "Question text", "a": "Answer text" }
]

Rules:
- Generate 3-10 flashcards depending on content density
- Questions should be specific and testable
- Answers should be concise but complete
- Focus on actionable knowledge
- Skip trivial or obvious information
- Output ONLY the JSON array, no other text`;

// ============================================================================
// Helpers
// ============================================================================

function parseModelSpec(spec: string): { provider: string; modelId: string } | null {
	const parts = spec.split("/");
	if (parts.length !== 2 || !parts[0] || !parts[1]) {
		return null;
	}
	return { provider: parts[0], modelId: parts[1] };
}

function wrapText(text: string, width: number, indent: string = ""): string[] {
	const words = text.split(/\s+/);
	const lines: string[] = [];
	let currentLine = indent;

	for (const word of words) {
		const testLine = currentLine + (currentLine === indent ? "" : " ") + word;
		if (testLine.length > width && currentLine !== indent) {
			lines.push(currentLine);
			currentLine = indent + word;
		} else {
			currentLine = testLine;
		}
	}

	if (currentLine !== indent) {
		lines.push(currentLine);
	}

	return lines.length > 0 ? lines : [indent];
}

function parseFlashcards(text: string): Flashcard[] | null {
	try {
		// Try to extract JSON array from response (in case model adds extra text)
		const jsonMatch = text.match(/\[[\s\S]*\]/);
		if (!jsonMatch) {
			return null;
		}
		const parsed = JSON.parse(jsonMatch[0]);
		if (!Array.isArray(parsed)) {
			return null;
		}
		// Validate structure
		const cards: Flashcard[] = [];
		for (const item of parsed) {
			if (typeof item === "object" && typeof item.q === "string" && typeof item.a === "string") {
				cards.push({ q: item.q, a: item.a });
			}
		}
		return cards.length > 0 ? cards : null;
	} catch {
		return null;
	}
}

function formatTimeAgo(timestamp: number): string {
	const seconds = Math.floor((Date.now() - timestamp) / 1000);

	if (seconds < 60) {
		return "just now";
	}

	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return `${minutes} minute${minutes !== 1 ? "s" : ""} ago`;
	}

	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return `${hours} hour${hours !== 1 ? "s" : ""} ago`;
	}

	const days = Math.floor(hours / 24);
	return `${days} day${days !== 1 ? "s" : ""} ago`;
}

function formatFlashcardsAsMarkdown(cards: Flashcard[]): string {
	const lines: string[] = ["# Flashcards", ""];

	for (let i = 0; i < cards.length; i++) {
		const card = cards[i];
		lines.push(`## Card ${i + 1}`);
		lines.push("");
		lines.push(`**Q:** ${card.q}`);
		lines.push("");
		lines.push(`**A:** ${card.a}`);
		lines.push("");
	}

	return lines.join("\n");
}

// ============================================================================
// Clipboard Utility
// ============================================================================

function isWaylandSession(): boolean {
	return process.env.XDG_SESSION_TYPE === "wayland" || !!process.env.WAYLAND_DISPLAY;
}

function copyToClipboard(text: string): void {
	const p = os.platform();
	const options = { input: text, timeout: 5000 };

	if (p === "darwin") {
		execSync("pbcopy", options);
	} else if (p === "win32") {
		execSync("clip", options);
	} else {
		// Linux - try wl-copy for Wayland, fall back to xclip/xsel for X11
		const isWayland = isWaylandSession();
		if (isWayland) {
			try {
				execSync("which wl-copy", { stdio: "ignore" });
				const proc = spawn("wl-copy", [], { stdio: ["pipe", "ignore", "ignore"] });
				proc.stdin.on("error", () => {});
				proc.stdin.write(text);
				proc.stdin.end();
				proc.unref();
			} catch {
				try {
					execSync("xclip -selection clipboard", options);
				} catch {
					execSync("xsel --clipboard --input", options);
				}
			}
		} else {
			try {
				execSync("xclip -selection clipboard", options);
			} catch {
				execSync("xsel --clipboard --input", options);
			}
		}
	}
}

// ============================================================================
// External Editor
// ============================================================================

/**
 * Opens text in an external editor and returns the edited content.
 * Returns null if no editor is configured or user didn't save.
 */
function openInExternalEditor(text: string, tui: TUI): string | null {
	const editorCmd = process.env.VISUAL || process.env.EDITOR;
	if (!editorCmd) {
		return null;
	}

	const tmpFile = path.join(os.tmpdir(), `pi-flashcards-${Date.now()}.md`);

	try {
		fs.writeFileSync(tmpFile, text, "utf-8");
		tui.stop();

		const [editor, ...editorArgs] = editorCmd.split(" ");
		const result = spawnSync(editor, [...editorArgs, tmpFile], {
			stdio: "inherit",
		});

		if (result.status === 0) {
			// User saved - return edited content
			return fs.readFileSync(tmpFile, "utf-8").replace(/\n$/, "");
		}
		// User quit without saving or error
		return null;
	} finally {
		try {
			fs.unlinkSync(tmpFile);
		} catch {
			// Ignore cleanup errors
		}
		tui.start();
		tui.requestRender(true);
	}
}

// ============================================================================
// Flashcard Viewer Component
// ============================================================================

interface FlashcardViewerResult {
	action: "exit" | "edit" | "copy";
}

interface FlashcardViewerOptions {
	cards: Flashcard[];
	tui: TUI;
	theme: Theme;
	done: (result: FlashcardViewerResult) => void;
}

function createFlashcardViewer({ cards, tui, theme, done }: FlashcardViewerOptions): Component {
	let currentIndex = 0;
	let revealed = false;
	let cachedLines: string[] | undefined;

	function refresh() {
		cachedLines = undefined;
		tui.requestRender();
	}

	return {
		render(width: number): string[] {
			if (cachedLines) return cachedLines;

			const card = cards[currentIndex];
			const lines: string[] = [];
			const contentWidth = Math.max(width - 4, 20);

			// Header
			lines.push(theme.fg("accent", "─".repeat(width)));
			lines.push(theme.fg("text", theme.bold(` Flashcard ${currentIndex + 1}/${cards.length}`)));
			lines.push(theme.fg("accent", "─".repeat(width)));
			lines.push("");

			// Question
			lines.push(theme.fg("accent", " Q: ") + truncateToWidth(card.q.split("\n")[0], contentWidth));
			const questionLines = wrapText(card.q, contentWidth, "    ");
			if (questionLines.length > 1 || card.q.includes("\n")) {
				const fullQuestionLines = card.q.split("\n").flatMap((line) => wrapText(line, contentWidth, "    "));
				for (let i = 1; i < fullQuestionLines.length; i++) {
					lines.push(fullQuestionLines[i]);
				}
			}
			lines.push("");

			// Answer (revealed or hidden)
			if (revealed) {
				const answerFirstLine = card.a.split("\n")[0];
				lines.push(theme.fg("success", " A: ") + truncateToWidth(answerFirstLine, contentWidth));
				const fullAnswerLines = card.a.split("\n").flatMap((line) => wrapText(line, contentWidth, "    "));
				for (let i = 1; i < fullAnswerLines.length; i++) {
					lines.push(fullAnswerLines[i]);
				}
			} else {
				lines.push(theme.fg("muted", " Press Enter to reveal answer..."));
			}

			lines.push("");
			lines.push(theme.fg("accent", "─".repeat(width)));

			// Footer with keybindings
			const hasEditor = !!(process.env.VISUAL || process.env.EDITOR);
			const editorHint = hasEditor ? " • e edit" : "";
			const hint = revealed
				? ` ←/→/h/l navigate • Enter next • y copy${editorHint} • Esc/q exit`
				: ` Enter reveal • ←/→/h/l navigate • y copy${editorHint} • Esc/q exit`;
			lines.push(theme.fg("dim", hint));
			lines.push(theme.fg("accent", "─".repeat(width)));

			cachedLines = lines;
			return lines;
		},

		invalidate() {
			cachedLines = undefined;
		},

		handleInput(data: string) {
			// Enter: reveal answer or go to next card
			if (matchesKey(data, Key.enter)) {
				if (!revealed) {
					revealed = true;
				} else if (currentIndex < cards.length - 1) {
					currentIndex++;
					revealed = false;
				}
				refresh();
				return;
			}

			// Left / h: previous card
			if (matchesKey(data, Key.left) || data === "h") {
				if (currentIndex > 0) {
					currentIndex--;
					revealed = false;
					refresh();
				}
				return;
			}

			// Right / l: next card
			if (matchesKey(data, Key.right) || data === "l") {
				if (currentIndex < cards.length - 1) {
					currentIndex++;
					revealed = false;
					refresh();
				}
				return;
			}

			// y: copy all cards to clipboard
			if (data === "y") {
				done({ action: "copy" });
				return;
			}

			// e: open in external editor
			if (data === "e") {
				done({ action: "edit" });
				return;
			}

			// Escape / q: exit
			if (matchesKey(data, Key.escape) || data === "q") {
				done({ action: "exit" });
			}
		},
	};
}

// ============================================================================
// Extension
// ============================================================================

export default function flashcards(pi: ExtensionAPI) {
	// In-memory cache for generated flashcards
	let cache: FlashcardCache | null = null;

	pi.registerCommand("flashcards", {
		description: "Generate flashcards from current conversation",
		handler: async (_args, ctx) => {
			// Validate UI availability
			if (!ctx.hasUI) {
				ctx.ui.notify("flashcards requires interactive mode", "error");
				return;
			}

			// Resolve model from env var or use default
			const modelSpec = process.env.PI_FLASHCARD_MODEL || DEFAULT_MODEL;
			const parsed = parseModelSpec(modelSpec);

			if (!parsed) {
				ctx.ui.notify(`Invalid model format: ${modelSpec}. Expected: provider/model`, "error");
				return;
			}

			const model = ctx.modelRegistry.find(parsed.provider, parsed.modelId);
			if (!model) {
				ctx.ui.notify(`Model not found: ${modelSpec}`, "error");
				return;
			}

			const apiKey = await ctx.modelRegistry.getApiKey(model);
			if (!apiKey) {
				ctx.ui.notify(`No API key for ${modelSpec}`, "error");
				return;
			}

			// Check for cached flashcards
			let cards: Flashcard[] | null = null;

			if (cache) {
				const timeAgo = formatTimeAgo(cache.timestamp);
				const choice = await ctx.ui.select(`Found ${cache.cards.length} cached flashcards (${timeAgo})`, [
					"View cached",
					"Regenerate",
				]);

				if (choice === undefined) {
					// User cancelled
					return;
				}

				if (choice === "View cached") {
					cards = cache.cards;
				}
				// If "Regenerate", fall through to generation
			}

			// Generate new flashcards if needed
			if (!cards) {
				// Extract conversation from current branch
				const branch = ctx.sessionManager.getBranch();
				const messages = branch
					.filter((entry): entry is SessionEntry & { type: "message" } => entry.type === "message")
					.map((entry) => entry.message);

				if (messages.length === 0) {
					ctx.ui.notify("No conversation to create flashcards from", "warning");
					return;
				}

				// Convert and serialize conversation
				const llmMessages = convertToLlm(messages);
				const conversationText = serializeConversation(llmMessages);

				if (!conversationText.trim()) {
					ctx.ui.notify("No conversation content to create flashcards from", "warning");
					return;
				}

				// Generate flashcards with loading UI
				cards = await ctx.ui.custom<Flashcard[] | null>((tui, theme, _kb, done) => {
					const loader = new BorderedLoader(tui, theme, `Generating flashcards with ${model.id}...`);
					loader.onAbort = () => done(null);

					const generate = async () => {
						const response = await complete(
							model,
							{
								systemPrompt: SYSTEM_PROMPT,
								messages: [
									{
										role: "user",
										content: [{ type: "text", text: conversationText }],
										timestamp: Date.now(),
									},
								],
							},
							{ apiKey, signal: loader.signal },
						);

						if (response.stopReason === "aborted") {
							return null;
						}

						const text = response.content
							.filter((c): c is { type: "text"; text: string } => c.type === "text")
							.map((c) => c.text)
							.join("");

						return parseFlashcards(text);
					};

					generate()
						.then(done)
						.catch((err) => {
							console.error("Flashcard generation failed:", err);
							done(null);
						});

					return loader;
				});

				// Handle generation result
				if (cards === null) {
					ctx.ui.notify("Flashcard generation cancelled or failed", "warning");
					return;
				}

				if (cards.length === 0) {
					ctx.ui.notify("No flashcards could be generated from this conversation", "warning");
					return;
				}

				// Update cache
				cache = { cards, timestamp: Date.now() };
			}

			// Display flashcard viewer
			const viewerResult = await ctx.ui.custom<FlashcardViewerResult>((tui, theme, _kb, done) => {
				return createFlashcardViewer({ cards: cards!, tui, theme, done });
			});

			// Handle copy action
			if (viewerResult.action === "copy") {
				const markdown = formatFlashcardsAsMarkdown(cards);
				try {
					copyToClipboard(markdown);
					ctx.ui.notify(`Copied ${cards.length} flashcard${cards.length !== 1 ? "s" : ""} to clipboard`, "info");
				} catch (error) {
					const msg = error instanceof Error ? error.message : String(error);
					ctx.ui.notify(`Failed to copy: ${msg}`, "error");
				}
				return;
			}

			// Handle edit action
			if (viewerResult.action === "edit") {
				const editorCmd = process.env.VISUAL || process.env.EDITOR;
				if (!editorCmd) {
					ctx.ui.notify("No editor configured. Set $EDITOR or $VISUAL environment variable.", "warning");
					return;
				}

				const markdown = formatFlashcardsAsMarkdown(cards);

				await ctx.ui.custom<void>((tui, _theme, _kb, done) => {
					openInExternalEditor(markdown, tui);
					done(undefined);
					return {
						render: () => [],
						invalidate: () => {},
					};
				});

				ctx.ui.notify("Editor closed", "info");
				return;
			}

			ctx.ui.notify(`Reviewed ${cards.length} flashcard${cards.length !== 1 ? "s" : ""}`, "info");
		},
	});
}
