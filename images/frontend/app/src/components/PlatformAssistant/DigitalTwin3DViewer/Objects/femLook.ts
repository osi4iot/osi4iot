// How a mesh of a FEM model looks when it does not show the colours of a result: a material (femMaterials.ts), its colour,
// the scale of its texture, and its bars as solids or lines. Chosen in the settings of the 3D model (the options of its
// collection), and saved in the 3D Model panel of the slide for everyone (femLooks: admin_api viewerLayoutValidation.ts,
// with the same materials).

export const FEM_MATERIALS = [
    "steel",
    "galvanized",
    "corten",
    "aluminium",
    "copper",
    "concrete",
    "brick",
    "stone",
    "asphalt",
    "timber",
    "glulam",
    "plywood",
    "glass",
    "rubber",
    "plastic",
    "fabric",
    "ground",
] as const;
export type FemMaterialName = (typeof FEM_MATERIALS)[number];

export const FEM_MATERIAL_LABELS: Record<FemMaterialName, string> = {
    steel: "Structural steel",
    galvanized: "Galvanized steel",
    corten: "Weathering steel (corten)",
    aluminium: "Aluminium",
    copper: "Copper",
    concrete: "Concrete",
    brick: "Brick",
    stone: "Stone",
    asphalt: "Asphalt",
    timber: "Timber",
    glulam: "Glued laminated timber",
    plywood: "Plywood",
    glass: "Glass",
    rubber: "Rubber",
    plastic: "Plastic",
    fabric: "Membrane fabric",
    ground: "Ground",
};
export const isFemMaterial = (value: unknown): value is FemMaterialName => FEM_MATERIALS.includes(value as FemMaterialName);

// the scale of the textures, as a power of ten: 0 for a model in metres, 3 for one in millimetres
export const MAX_TEXTURE_SCALE = 3;
const COLOR = /^#[0-9a-fA-F]{6}$/;

export interface FemLook {
    material?: FemMaterialName;
    // "#rrggbb": the tint of the material, or the colour of the mesh without one
    color?: string;
    textureScale?: number;
    showBarSections?: boolean;
}
// the same, chosen in this session: "" is the default of the model, over what is saved
export type FemLookOptions = Omit<FemLook, "material"> & { material?: FemMaterialName | "" };

// What a value has of a look: undefined if nothing
export const sanitizeFemLook = (value: unknown): FemLook | undefined => {
    const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const out: FemLook = {};
    if (isFemMaterial(v.material)) out.material = v.material;
    if (typeof v.color === "string" && COLOR.test(v.color)) out.color = v.color;
    if (out.material && typeof v.textureScale === "number" && Math.abs(v.textureScale) <= MAX_TEXTURE_SCALE && v.textureScale !== 0) out.textureScale = v.textureScale;
    if (v.showBarSections === true) out.showBarSections = true;
    return Object.keys(out).length ? out : undefined;
};

export const sanitizeFemLooks = (value: unknown): Record<string, FemLook> | undefined => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const looks = Object.entries(value).flatMap(([name, v]) => {
        const look = sanitizeFemLook(v);
        return look ? [[name, look] as const] : [];
    });
    return looks.length ? Object.fromEntries(looks) : undefined;
};

// The look of a collection: what was chosen in this session, over what is saved in the slide
export const femLookOf = (chosen: FemLookOptions | undefined, saved: FemLook | undefined): FemLook =>
    sanitizeFemLook({
        material: chosen?.material ?? saved?.material,
        color: chosen?.color ?? saved?.color,
        textureScale: chosen?.textureScale ?? saved?.textureScale,
        showBarSections: chosen?.showBarSections ?? saved?.showBarSections,
    }) ?? {};

// The options of the collections with their look
export const withFemLooks = <T extends object>(options: Record<string, T>, saved: Record<string, FemLook> | undefined): Record<string, T> =>
    saved
        ? Object.fromEntries(
              Object.entries(options).map(([name, o]) => {
                  const { material: _m, color: _c, textureScale: _t, showBarSections: _s, ...rest } = o as FemLookOptions;
                  return [name, { ...rest, ...femLookOf(o as FemLookOptions, saved[name]) } as T];
              }),
          )
        : options;

export const sameFemLook = (a: FemLook, b: FemLook): boolean =>
    a.material === b.material && a.color === b.color && (a.textureScale ?? 0) === (b.textureScale ?? 0) && !!a.showBarSections === !!b.showBarSections;
