// How the icons of the assets and the sensors are coloured. One of a single colour (black, white or a grey, or without
// any) is a shape: each page draws it in the colour it needs (the state of the asset, its folder…). One with colours of
// its own keeps them, over a light plate, and what the page has to say goes around it. It is decided when it is drawn,
// so it holds also for the icons stored before. Pure: only the DOM parser.

// under an icon with colours of its own: they are drawn for a light background
export const PLATE = "#f1f3f5";

export interface IconLook {
    // it has colours of its own
    own: boolean;
    // it is of one colour, but says which one: it is drawn with drawnIcon, which puts there the colour of the page
    written: boolean;
    // its text as it is drawn: that one colour is "currentColor"
    svg: string;
}

const SHAPES = new Set(["path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan"]);
const NOT_DRAWN = new Set(["defs", "clippath", "mask", "metadata", "style", "title", "desc"]);
const GREYS = /^(black|white|silver|gainsboro|whitesmoke|(dark|light|dim)?gr[ae]y)$/;
// the parts the platform's own icons cut out of their shape
const CUT_OUT = /(^|\s)(hollow|locationPin|icon)(\s|$)/;

const parse = (svg: string): SVGSVGElement | null => {
    // (the icons written for a page may lack the namespace, which an image needs)
    const text = /<svg[^>]*\sxmlns\s*=/i.test(svg) ? svg : svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    const root = doc.documentElement;
    return doc.querySelector("parsererror") || root.localName !== "svg" ? null : (root as unknown as SVGSVGElement);
};

const serialized = (el: Element): string => new XMLSerializer().serializeToString(el);

type Paint = "fill" | "stroke";
const PAINTS: Paint[] = ["fill", "stroke"];
const inText = (paint: Paint) => new RegExp(`(^|[;{\\s])(${paint}\\s*:\\s*)([^;}!]+)`, "gi");

// the colour a declaration gives to a paint, or null
const declared = (style: string | null, paint: Paint): string | null => {
    const found = [...(style ?? "").matchAll(inText(paint))];
    return found.length ? found[found.length - 1][3].trim() : null;
};

interface Rule {
    selector: string;
    body: string;
}

const rulesOf = (root: Element): Rule[] =>
    [...root.getElementsByTagName("*")]
        .filter((el) => el.localName === "style")
        .flatMap((el) => [...(el.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)])
        .map(([, selector, body]) => ({ selector: selector.trim(), body }));

const matches = (el: Element, selector: string): boolean => {
    try {
        return el.matches(selector);
    } catch {
        return false;
    }
};

// a colour as "#rrggbb" when it can be, to compare them
const normal = (color: string): string => {
    const text = color.toLowerCase().replace(/\s+/g, "");
    if (text === "black") return "#000000";
    if (text === "white") return "#ffffff";
    const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/.exec(text);
    if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
    const long = /^(#[0-9a-f]{6})([0-9a-f]{2})?$/.exec(text);
    if (long) return long[1];
    const rgb = /^rgba?\((\d+)[, ](\d+)[, ](\d+)/.exec(color.toLowerCase().replace(/\s*,\s*/g, ","));
    if (rgb) return `#${rgb.slice(1, 4).map((v) => Math.min(255, Number(v)).toString(16).padStart(2, "0")).join("")}`;
    return text;
};

const isGrey = (color: string): boolean => {
    const hex = /^#(..)(..)(..)$/.exec(color);
    if (!hex) return GREYS.test(color);
    const rgb = hex.slice(1).map((v) => parseInt(v, 16));
    return Math.max(...rgb) - Math.min(...rgb) <= 12;
};

// what is seen of an icon: its colours (black where it says none, as a browser draws it)
const colorsOf = (root: Element): Set<string> => {
    const rules = rulesOf(root);
    const colors = new Set<string>();
    const visit = (el: Element, inherited: Record<Paint, string>) => {
        const tag = el.localName.toLowerCase();
        if (NOT_DRAWN.has(tag)) return;
        const paints = { ...inherited };
        for (const paint of PAINTS) {
            const ofRules = rules.filter((r) => matches(el, r.selector)).map((r) => declared(r.body, paint)).filter((v) => v !== null);
            const value = declared(el.getAttribute("style"), paint) ?? ofRules[ofRules.length - 1] ?? el.getAttribute(paint);
            if (value && value !== "inherit") paints[paint] = value;
        }
        if (SHAPES.has(tag)) {
            for (const paint of PAINTS) {
                const value = paints[paint];
                if (/^(none|transparent)$/i.test(value)) continue;
                colors.add(/^currentcolor$/i.test(value) ? "#000000" : normal(value));
            }
        }
        for (const child of [...el.children]) visit(child, paints);
    };
    visit(root, { fill: "#000000", stroke: "none" });
    return colors;
};

const TINT = "currentColor";
const asTint = (value: string): string => (/^\s*(none|transparent|inherit)\s*$/i.test(value) ? value : TINT);

// the one colour an icon says, as that of the page; false: it says none
const writeTint = (root: Element): boolean => {
    let written = false;
    const set = (before: string, after: string, put: (text: string) => void) => {
        if (before === after) return;
        put(after);
        written = true;
    };
    for (const el of [root, ...root.getElementsByTagName("*")]) {
        for (const paint of PAINTS) {
            const value = el.getAttribute(paint);
            if (value !== null) {
                set(value, asTint(value), (v) => el.setAttribute(paint, v));
                if (value === TINT) written = true;
            }
            const inStyle = (text: string) => text.replace(inText(paint), (_, start: string, name: string, v: string) => `${start}${name}${asTint(v)}`);
            const style = el.getAttribute("style");
            if (style) set(style, inStyle(style), (v) => el.setAttribute("style", v));
            if (el.localName === "style") set(el.textContent ?? "", inStyle(el.textContent ?? ""), (v) => (el.textContent = v));
        }
    }
    return written;
};

const looks = new Map<string, IconLook>();

export const iconLook = (svg: string): IconLook => {
    let look = looks.get(svg);
    if (!look) {
        look = { own: false, written: false, svg };
        const root = parse(svg);
        // the icons of the platform say what is cut out of them with a class: they are of one colour
        const cut = root && [...root.getElementsByTagName("*")].some((el) => CUT_OUT.test(el.getAttribute("class") ?? ""));
        if (root && !cut) {
            const colors = [...colorsOf(root)];
            const own = colors.length > 1 || colors.some((c) => !isGrey(c));
            if (own) look = { own, written: false, svg };
            else if (writeTint(root)) look = { own, written: true, svg: serialized(root) };
        }
        looks.set(svg, look);
    }
    return look;
};

// The icon as an <svg> of a size in a place, in a colour if it is of one; "" if it is not an SVG
export const drawnIcon = (svg: string, color: string, size: number, at?: { x: number; y: number }): string => {
    const { own, svg: text } = iconLook(svg);
    const root = parse(text);
    if (!root) return "";
    const side = (name: string) => parseFloat(root.getAttribute(name) ?? "") || 0;
    if (!root.getAttribute("viewBox")) root.setAttribute("viewBox", `0 0 ${side("width") || 24} ${side("height") || 24}`);
    root.setAttribute("width", String(size));
    root.setAttribute("height", String(size));
    if (at) {
        root.setAttribute("x", String(at.x));
        root.setAttribute("y", String(at.y));
    }
    if (!own) {
        root.setAttribute("color", color);
        if (!root.hasAttribute("fill")) root.setAttribute("fill", color);
    }
    return serialized(root);
};

const asUrl = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;

// An icon as an image, with the colour given to what is of one colour; what has its own ones, over a plate (plate: false,
// where the page puts a light background). As an image nothing in it runs, also in a file that admin_api has not checked
// yet, and its styles do not reach the page.
export const iconImage = (svg: string, color = "#e0e0dc", plate = true): string => {
    if (!iconLook(svg).own || !plate) {
        const icon = drawnIcon(svg, color, 64);
        return icon && asUrl(icon);
    }
    return asUrl(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" rx="12" fill="${PLATE}"/>` +
            `${drawnIcon(svg, color, 50, { x: 7, y: 7 })}</svg>`,
    );
};

// The marker of an asset that moves: its icon in a pin of the colour of its state, white or, with its own colours, over a
// plate. (The same pin as markerOfIcon of admin_api.)
export const iconMarker = (svg: string, color: string): string => {
    const { own } = iconLook(svg);
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">` +
        `<g style="fill:${color};stroke:none"><rect x="73" y="0" width="366" height="366" rx="72"/><path d="M197 364 256 512 315 364z"/></g>` +
        (own ? `<rect x="109" y="36" width="294" height="294" rx="44" fill="${PLATE}"/>${drawnIcon(svg, color, 246, { x: 133, y: 60 })}` : drawnIcon(svg, "#ffffff", 276, { x: 118, y: 45 })) +
        `</svg>`
    );
};

// a marker made from the icon by admin_api or the form of the templates, not a file of its own
const MADE_MARKER = /M197 364 256 512 315 364z|id="rect233"/;
export const isMadeMarker = (marker: string): boolean => MADE_MARKER.test(marker);
