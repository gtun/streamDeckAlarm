/**
 * On-screen door/window status panel (Windows only).
 *
 * The panel is a borderless, always-on-top WPF window shown by a small PowerShell helper
 * (`popup/popup.ps1`) that the plugin keeps running, so repeat presses appear instantly.
 * The layout is built here as XAML; the helper only parses and shows it.
 */
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import url from "node:url";

import type { ContactSensor } from "./alarmdotcom";

// ---------------------------------------------------------------- XAML

const C = {
	bg: "#1E2024",
	border: "#3A3D43",
	divider: "#2E3136",
	text: "#E8EAED",
	muted: "#9AA0A6",
	open: "#FF6B6B",
	openBg: "#3A2224",
	closed: "#4CC97A",
	closedBg: "#1F3527",
	warn: "#E0B341",
};

const DOOR = "M3,1 H17 V23 H3 Z M13,12 m-1.2,0 a1.2,1.2 0 1,0 2.4,0 a1.2,1.2 0 1,0 -2.4,0";
const WINDOW = "M2,2 H22 V22 H2 Z M12,2 V22 M2,12 H22";
const CHECK = "M6,13 L11,18 L20,7";
const OPEN_DOOR = "M4,23 V1 H20 V23 M4,1 L12,4 V24 L4,22 Z";

const x = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function icon(data: string, color: string, size = 18, fill = false): string {
	return `<Viewbox Width="${size}" Height="${size}" VerticalAlignment="Center"><Canvas Width="24" Height="24"><Path Data="${data}" Stroke="${color}" StrokeThickness="2" StrokeLineJoin="Round" StrokeStartLineCap="Round" StrokeEndLineCap="Round"${fill ? ` Fill="${color}"` : ""}/></Canvas></Viewbox>`;
}

function sensorRow(s: ContactSensor, color: string, last: boolean): string {
	const note = s.unknown ? "status unknown" : s.bypassed ? "bypassed" : "";
	return (
		`<Border BorderBrush="${C.divider}" BorderThickness="0,0,0,${last ? 0 : 1}" Padding="0,8">` +
		`<DockPanel>` +
		`<ContentControl DockPanel.Dock="Left" Margin="0,0,10,0">${icon(s.kind === "window" ? WINDOW : DOOR, s.unknown ? C.warn : color)}</ContentControl>` +
		(note ? `<TextBlock DockPanel.Dock="Right" Text="${note}" Foreground="${C.muted}" FontSize="12" VerticalAlignment="Center" Margin="8,0,0,0"/>` : "") +
		`<TextBlock Text="${x(s.name)}" Foreground="${C.text}" FontSize="15" VerticalAlignment="Center" TextTrimming="CharacterEllipsis"/>` +
		`</DockPanel></Border>`
	);
}

function column(title: string, color: string, sensors: ContactSensor[]): string {
	return (
		`<StackPanel>` +
		`<TextBlock Text="${x(title)}" Foreground="${color}" FontSize="14" FontWeight="SemiBold" Margin="0,0,0,4"/>` +
		sensors.map((s, i) => sensorRow(s, color, i === sensors.length - 1)).join("") +
		`</StackPanel>`
	);
}

function summary(glyph: string, color: string, bg: string, title: string, sub: string): string {
	return (
		`<StackPanel Orientation="Horizontal" Margin="20,22,24,24">` +
		`<Grid Width="56" Height="56" Margin="0,0,16,0"><Ellipse Fill="${bg}"/>` +
		`<ContentControl HorizontalAlignment="Center" VerticalAlignment="Center">${icon(glyph, color, 30)}</ContentControl></Grid>` +
		`<StackPanel VerticalAlignment="Center">` +
		`<TextBlock Text="${x(title)}" Foreground="${C.text}" FontSize="20" FontWeight="SemiBold"/>` +
		`<TextBlock Text="${x(sub)}" Foreground="${C.muted}" FontSize="14" Margin="0,2,0,0"/>` +
		`</StackPanel></StackPanel>`
	);
}

const plural = (n: number) => (n === 1 ? "door or window" : "doors and windows");

/** Builds the WPF window for the given sensors. */
export function sensorPanelXaml(sensors: ContactSensor[], updatedAt: Date, opts: { stale?: boolean } = {}): string {
	const open = sensors.filter((s) => s.open);
	const closed = sensors.filter((s) => !s.open);
	const time = updatedAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
	const anyOpen = open.length > 0;

	let body: string;
	let width = 440;
	if (sensors.length === 0) {
		body = summary(WINDOW, C.muted, C.divider, "No door or window sensors", "Alarm.com didn't report any contact sensors");
	} else if (!anyOpen) {
		body = summary(CHECK, C.closed, C.closedBg, "Everything's closed", `All ${closed.length} ${plural(closed.length)} are closed`);
	} else if (closed.length === 0) {
		body = summary(OPEN_DOOR, C.open, C.openBg, "Everything's open", `All ${open.length} ${plural(open.length)} are open`);
	} else {
		width = 560;
		body =
			`<ScrollViewer MaxHeight="640" VerticalScrollBarVisibility="Auto"><Grid Margin="20,14,20,12">` +
			`<Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="24"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>` +
			`<ContentControl Grid.Column="0">${column(`Open · ${open.length}`, C.open, open)}</ContentControl>` +
			`<ContentControl Grid.Column="2">${column(`Closed · ${closed.length}`, C.closed, closed)}</ContentControl>` +
			`</Grid></ScrollViewer>`;
	}

	const headerIcon = anyOpen ? icon("M12,3 L22,20 H2 Z M12,10 V14 M12,17 V17.5", C.open, 16) : icon("M12,2 L20,5 V11 C20,16 16.5,19.5 12,22 C7.5,19.5 4,16 4,11 V5 Z", C.closed, 16);
	const status = `${opts.stale ? "Couldn't refresh · last " : "Updated "}${time} · Esc to close`;

	return (
		`<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" ` +
		`Title="Doors and windows" WindowStyle="None" AllowsTransparency="True" Background="Transparent" ` +
		`ResizeMode="NoResize" SizeToContent="WidthAndHeight" Topmost="True" ShowInTaskbar="False" ` +
		`FontFamily="Segoe UI" TextOptions.TextFormattingMode="Display">` +
		`<Border Width="${width}" Background="${C.bg}" BorderBrush="${C.border}" BorderThickness="1" CornerRadius="12">` +
		`<StackPanel>` +
		`<Border BorderBrush="${C.divider}" BorderThickness="0,0,0,1" Padding="14,10"><DockPanel>` +
		`<ContentControl DockPanel.Dock="Left" Margin="0,0,8,0">${headerIcon}</ContentControl>` +
		`<TextBlock DockPanel.Dock="Right" Text="${x(status)}" Foreground="${opts.stale ? C.warn : C.muted}" FontSize="12" VerticalAlignment="Center"/>` +
		`<TextBlock Text="Doors and windows" Foreground="${C.muted}" FontSize="13" VerticalAlignment="Center"/>` +
		`</DockPanel></Border>` +
		body +
		`</StackPanel></Border></Window>`
	);
}

// ---------------------------------------------------------------- host process

/** Where the panel appears on the main screen's work area (the area not covered by the taskbar). */
export const POPUP_POSITIONS = [
	"top-left",
	"top-center",
	"top-right",
	"middle-left",
	"center",
	"middle-right",
	"bottom-left",
	"bottom-center",
	"bottom-right",
] as const;
export type PopupPosition = (typeof POPUP_POSITIONS)[number];

export type PopupPlacement = {
	position: PopupPosition;
	/** Gap between the panel and the screen edges it sits against, in device-independent pixels. */
	margin: number;
};

/** Keeps the PowerShell popup helper running and talks to it over stdin/stdout. */
class PopupHost {
	private proc?: ChildProcessWithoutNullStreams;
	private open = false;
	/** Receives helper errors (stderr / "error ..." lines) for the plugin log. */
	log: (msg: string) => void = () => undefined;

	get supported(): boolean {
		return process.platform === "win32";
	}

	get isOpen(): boolean {
		return this.open;
	}

	private ensure(): ChildProcessWithoutNullStreams {
		if (this.proc && this.proc.exitCode === null) return this.proc;
		const here = path.dirname(url.fileURLToPath(import.meta.url)); // <plugin>/bin
		const script = path.join(here, "..", "popup", "popup.ps1");
		const proc = spawn(
			"powershell.exe",
			["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", script],
			{ windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
		);
		readline.createInterface({ input: proc.stdout }).on("line", (line) => {
			if (line === "shown") this.open = true;
			else if (line === "closed") this.open = false;
			else if (line.startsWith("error ")) this.log(line.slice(6));
		});
		proc.stderr.on("data", (d) => this.log(String(d).trim()));
		proc.on("exit", () => {
			this.open = false;
			if (this.proc === proc) this.proc = undefined;
		});
		proc.on("error", () => undefined);
		this.proc = proc;
		return proc;
	}

	/** Starts the helper ahead of time so the first press is fast. */
	warmUp(): void {
		if (this.supported) this.ensure();
	}

	show(xaml: string, timeoutMs: number, place: PopupPlacement): void {
		this.open = true;
		this.ensure().stdin.write(JSON.stringify({ cmd: "show", xaml, timeoutMs, ...place }) + "\n");
	}

	close(): void {
		this.open = false;
		this.proc?.stdin.write(JSON.stringify({ cmd: "close" }) + "\n");
	}
}

export const popup = new PopupHost();
