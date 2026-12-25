// The SVG icon of an asset or a sensor given by hand (Custom asset, Custom sensor; docs/grafo_assets.md §23), from the
// icon library of the page or a file. It is put in the page as it is, so only what draws is accepted, and it is stored
// ready to be drawn at any size. Pure: no database.

export const ICON_MAX_BYTES = 200 * 1024;

// the elements an icon may have; those of an editor (sodipodi:namedview, rdf:RDF…) draw nothing and are left out
const DRAWING = new Set(
	(
		"svg g path rect circle ellipse line polyline polygon text tspan defs title desc style symbol use clippath mask " +
		"lineargradient radialgradient stop pattern filter feblend fecolormatrix fecomposite feflood fegaussianblur feoffset femerge femergenode metadata"
	).split(" ")
);

const withoutProlog = (svg: string): string =>
	svg
		.replace(/^\uFEFF/, "")
		.replace(/<\?[\s\S]*?\?>/g, "")
		.replace(/<!--[\s\S]*?-->/g, "")
		.replace(/<!DOCTYPE[^>[]*(\[[\s\S]*?\])?[^>]*>/gi, "")
		.replace(/<metadata[\s>][\s\S]*?<\/metadata\s*>/gi, "")
		.trim();

// What is wrong in an icon, or null
export const iconProblem = (svg: unknown): string | null => {
	if (typeof svg !== "string" || svg.trim() === "") return "The icon is an SVG";
	if (Buffer.byteLength(svg) > ICON_MAX_BYTES) return `The icon has at most ${ICON_MAX_BYTES / 1024} KB`;
	const s = withoutProlog(svg);
	if (!/^<svg[\s>]/i.test(s) || !/<\/svg\s*>$/i.test(s)) return "The icon is not an SVG file";
	if (/<!/.test(s)) return "The icon has parts that are not drawings";
	for (const [, name] of s.matchAll(/<\/?\s*([^\s/>]+)/g)) {
		// with a prefix the browser does not know it: it draws nothing and runs nothing
		if (/^[a-z][\w.-]*:[a-z][\w.-]*$/i.test(name)) continue;
		if (!DRAWING.has(name.toLowerCase())) return `The icon has <${name.slice(0, 30)}>: only drawings are accepted`;
	}
	// event handlers, however they are separated (<svg/onload=…>)
	if (/[\s/"']on[a-z]+\s*=/i.test(s)) return "The icon has event handlers";
	for (const [, , value] of s.matchAll(/(?:xlink:)?href\s*=\s*(["']?)([^"'\s>]*)/gi)) {
		if (!value.startsWith("#")) return "The icon has links: it can only name its own parts";
	}
	// style: nothing from outside, also with its letters written as &#117;
	const styles = s.replace(/&#(x?)([0-9a-f]+);?/gi, (_, hex: string, code: string) => {
		const n = parseInt(code, hex ? 16 : 10);
		return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
	});
	if (/@import|expression\s*\(|javascript:|\\[0-9a-f]/i.test(styles)) return "The icon has styles that are not accepted";
	for (const [, , value] of styles.matchAll(/url\(\s*(["']|&quot;)?([^)]*)\)/gi)) {
		if (!value.trim().startsWith("#")) return "The icon takes something from outside";
	}
	return null;
};

const attribute = (tag: string, name: string): string | null => {
	const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag);
	return m ? (m[2] ?? m[3]) : null;
};

// An icon (without problems) as it is stored: without prolog, with its viewBox and without a size of its own
export const normalizedIcon = (svg: string): string => {
	const s = withoutProlog(svg);
	const tag = /^<svg(?:"[^"]*"|'[^']*'|[^>"'])*>/i.exec(s)[0];
	const width = parseFloat(attribute(tag, "width") ?? "") || 0;
	const height = parseFloat(attribute(tag, "height") ?? "") || 0;
	let open = tag.replace(/\s(width|height)\s*=\s*("[^"]*"|'[^']*')/gi, "");
	const add: string[] = [];
	if (attribute(tag, "xmlns") === null) add.push(`xmlns="http://www.w3.org/2000/svg"`);
	if (/xlink:/.test(s) && attribute(tag, "xmlns:xlink") === null) add.push(`xmlns:xlink="http://www.w3.org/1999/xlink"`);
	if (attribute(tag, "viewBox") === null) add.push(`viewBox="0 0 ${width || height || 24} ${height || width || 24}"`);
	if (add.length) open = open.replace(/^<svg/i, `<svg ${add.join(" ")}`);
	return open + s.slice(tag.length);
};

// The marker of an asset on the map, made from its icon (white, in a pin): the frontend changes its #2a81cb by the
// colour of the asset's state
export const markerOfIcon = (icon: string): string =>
	`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">` +
	`<g style="fill:#2a81cb;stroke:none"><rect x="73" y="0" width="366" height="366" rx="72"/><path d="M197 364 256 512 315 364z"/></g>` +
	`<svg x="118" y="45" width="276" height="276" style="fill:#ffffff">${icon}</svg></svg>`;

// The name of the type of what is made without a template
export const CUSTOM_TYPE = "Custom";
