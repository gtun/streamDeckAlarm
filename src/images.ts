/**
 * Key images, generated as SVG (144x144) so every state can be drawn without image assets.
 */

export const COLORS = {
	disarm: "#2e9e4f",
	stay: "#f08a00",
	away: "#d93636",
	pending: "#d9a400",
	neutral: "#5f6368",
	bg: "#16181c",
};

export type IconName =
	| "unlocked"
	| "locked"
	| "home"
	| "away"
	| "toggle"
	| "alert"
	| "hourglass"
	| "question"
	| "key"
	| "shieldDisarmed"
	| "shieldStay"
	| "shieldAway"
	| "door"
	| "doorOpen"
	| "sensors"
	| "toggleSensors";

const SHIELD = "M72 24 L106 37 V62 C106 83 92 97 72 106 C52 97 38 83 38 62 V37 Z";
const shield = (c: string, glyph: string) =>
	`<path d="${SHIELD}" fill="${c}" stroke="${c}" stroke-width="4" stroke-linejoin="round"/>` + glyph;
const glyph = (width = 7) => `fill="none" stroke="#ffffff" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"`;

export const ICON_NAMES = (): IconName[] => Object.keys(ICONS) as IconName[];

const ICONS: Record<IconName, (c: string) => string> = {
	shieldDisarmed: (c) => shield(c, `<path d="M58 64 H86" ${glyph()}/>`),
	shieldStay: (c) =>
		shield(c, `<circle cx="72" cy="52" r="9" ${glyph(6)}/><path d="M55 86 C55 72 89 72 89 86" ${glyph(6)}/>`),
	shieldAway: (c) => shield(c, `<path d="M57 64 L68 75 L89 52" ${glyph()}/>`),
	door: (c) =>
		`<rect x="48" y="28" width="48" height="72" rx="3" fill="none" stroke="${c}" stroke-width="7"/>` +
		`<circle cx="84" cy="66" r="4.5" fill="${c}"/>`,
	doorOpen: (c) =>
		`<path d="M48 100 V28 H96 V100" fill="none" stroke="${c}" stroke-width="7" stroke-linejoin="round"/>` +
		`<path d="M48 28 L76 36 V108 L48 100 Z" fill="${c}"/>`,
	sensors: (c) =>
		`<rect x="34" y="34" width="40" height="64" rx="3" fill="none" stroke="${c}" stroke-width="6"/><circle cx="64" cy="68" r="4" fill="${c}"/>` +
		`<rect x="82" y="44" width="30" height="34" rx="3" fill="none" stroke="${c}" stroke-width="6"/><path d="M97 44 V78 M82 61 H112" stroke="${c}" stroke-width="5"/>`,
	toggleSensors: (c) =>
		`<path transform="translate(-6 10) scale(0.8)" d="${SHIELD}" fill="none" stroke="${c}" stroke-width="8" stroke-linejoin="round"/>` +
		`<rect x="80" y="40" width="30" height="50" rx="2" fill="none" stroke="${c}" stroke-width="6"/><circle cx="102" cy="66" r="3.5" fill="${c}"/>`,
	unlocked: (c) =>
		`<path d="M58 54 V38 a14 14 0 0 1 28 0 v4" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round"/>` +
		`<rect x="46" y="52" width="52" height="38" rx="7" fill="${c}"/>`,
	locked: (c) =>
		`<path d="M58 54 V40 a14 14 0 0 1 28 0 V54" fill="none" stroke="${c}" stroke-width="7"/>` +
		`<rect x="46" y="52" width="52" height="38" rx="7" fill="${c}"/>`,
	home: (c) =>
		`<path d="M40 60 L72 34 L104 60" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>` +
		`<path d="M48 56 V90 H96 V56" fill="none" stroke="${c}" stroke-width="7" stroke-linejoin="round"/>` +
		`<rect x="64" y="68" width="16" height="22" fill="${c}"/>`,
	away: (c) =>
		`<path d="M76 40 V34 H44 V90 H76 V84" fill="none" stroke="${c}" stroke-width="7" stroke-linejoin="round"/>` +
		`<path d="M62 62 H104 M90 48 L104 62 L90 76" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`,
	toggle: (c) =>
		`<rect x="38" y="48" width="68" height="34" rx="17" fill="none" stroke="${c}" stroke-width="6"/>` +
		`<circle cx="89" cy="65" r="11" fill="${c}"/>`,
	alert: (c) =>
		`<path d="M72 32 L106 90 H38 Z" fill="none" stroke="${c}" stroke-width="7" stroke-linejoin="round"/>` +
		`<path d="M72 52 V70" stroke="${c}" stroke-width="7" stroke-linecap="round"/><circle cx="72" cy="80" r="4" fill="${c}"/>`,
	hourglass: (c) =>
		`<path d="M52 34 H92 M52 90 H92 M56 34 C56 54 88 54 88 62 C88 70 56 70 56 90 M88 34 C88 54 56 54 56 62 C56 70 88 70 88 90" fill="none" stroke="${c}" stroke-width="6" stroke-linecap="round"/>`,
	question: (c) =>
		`<path d="M58 48 a14 14 0 1 1 20 12 c-5 3 -6 6 -6 12" fill="none" stroke="${c}" stroke-width="7" stroke-linecap="round"/>` +
		`<circle cx="72" cy="86" r="4.5" fill="${c}"/>`,
	key: (c) =>
		`<circle cx="56" cy="62" r="14" fill="none" stroke="${c}" stroke-width="7"/>` +
		`<path d="M70 62 H104 M94 62 V74 M84 62 V70" stroke="${c}" stroke-width="7" stroke-linecap="round"/>`,
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type KeyImage = {
	icon: IconName;
	/** Color of the icon (and label when no background fill is used). */
	color: string;
	/** Optional solid background; defaults to the dark key background. */
	fill?: string;
	/** One or two short label lines below the icon. */
	lines: string[];
	/** Draw a thin colored ring around the key (used for "tap again"). */
	ring?: string;
	/** Large text (e.g. a count) drawn instead of the icon. */
	big?: string;
	/** Small circle in the top-right corner: a short text (e.g. a count), or a check mark when there's no text. */
	badge?: { color: string; text?: string };
};

function badgeSvg({ color, text }: { color: string; text?: string }, bg: string): string {
	const r = text && text.length > 2 ? 25 : 21;
	const cx = 140 - r - 6;
	const inner = text
		? `<text x="${cx}" y="${30 + 8.5}" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-weight="700" font-size="${text.length > 1 ? 22 : 25}" fill="#ffffff">${esc(text)}</text>`
		: `<path d="M${cx - 9} 30 L${cx - 2} 37 L${cx + 10} 23" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;
	return `<circle cx="${cx}" cy="30" r="${r}" fill="${color}" stroke="${bg}" stroke-width="5"/>` + inner;
}

export function keySvg({ icon, color, fill, lines, ring, big, badge }: KeyImage): string {
	const bg = fill ?? COLORS.bg;
	const iconColor = fill ? "#ffffff" : color;
	const text = lines.slice(0, 2);
	const size = Math.max(...text.map((l) => l.length), 1) > 10 ? 17 : 20;
	const ys = text.length === 2 ? [114, 134] : [122];
	const label = text
		.map(
			(l, i) =>
				`<text x="72" y="${ys[i]}" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-weight="600" font-size="${size}" fill="#ffffff">${esc(l)}</text>`,
		)
		.join("");
	const ringSvg = ring ? `<rect x="4" y="4" width="136" height="136" rx="20" fill="none" stroke="${ring}" stroke-width="8"/>` : "";
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">` +
		`<rect width="144" height="144" fill="${bg}"/>` +
		(big
			? `<text x="72" y="88" text-anchor="middle" font-family="Segoe UI, Helvetica, Arial, sans-serif" font-weight="700" font-size="64" fill="${fill ? "#ffffff" : color}">${esc(big)}</text>`
			: `<g transform="translate(0 -8)">${ICONS[icon](iconColor)}</g>`) +
		label +
		(badge ? badgeSvg(badge, bg) : "") +
		ringSvg +
		`</svg>`
	);
}

export function keyImage(img: KeyImage): string {
	return `data:image/svg+xml;charset=utf8,${encodeURIComponent(keySvg(img))}`;
}
