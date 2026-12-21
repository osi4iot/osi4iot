// The materials of the FEM meshes (steel, concrete, wood…): the standard material of three.js with a texture calculated in
// the shader for each pixel, from the place of the point in the material (femTextureCoords.ts). It needs neither images
// nor texture coordinates, which the FEM meshes do not have, and it does not repeat. Each pattern fades out where it is
// smaller than a pixel, so that it does not flicker from afar.
import * as THREE from "three";
import type { FemMaterialName } from "./femLook";
import { FEM_TEXTURE } from "./femTextureCoords";

interface FemMaterialSpec {
    color: number;
    metalness: number;
    roughness: number;
    opacity?: number;
    // it has a grain: along the bars, or along the longest side of the mesh
    grain?: boolean;
    // GLSL: from p (the point, in metres), n (the normal there, absolute) and px (the size of a pixel, in metres), it changes
    // tint (over the colour), rough (added to the roughness) and h (the relief, in metres)
    surface: string;
}

const MASONRY = /* glsl */ `
    // courses: the size of a piece with its joint, and the joint. Seen from above, the pieces too
    vec2 face = n.y > max(n.x, n.z) ? p.xz : n.x > n.z ? p.zy : p.xy;
    vec2 piece = PIECE;
    float row = floor(face.y / piece.y);
    face.x += piece.x * SHIFT(row);
    vec2 cell = floor(face / piece);
    vec2 inside = (0.5 - abs(fract(face / piece) - 0.5)) * piece;
    float edge = min(inside.x, inside.y) - 0.5 * JOINT;
    float soft = max(0.15 * JOINT, 0.7 * px);
    float joint = 1.0 - smoothstep(-soft, soft, edge);
    // from afar, the mean
    joint = mix(joint, JOINT * (1.0 / piece.x + 1.0 / piece.y), smoothstep(0.25, 0.8, px / piece.y));
    float own = (femHash(vec3(cell, 3.0)) - 0.5) * femFade(1.0 / piece.y, px);
`;

const SPECS: Record<FemMaterialName, FemMaterialSpec> = {
    steel: {
        color: 0x8a9099,
        metalness: 0.6,
        roughness: 0.45,
        surface: `
            // the mill scale: fine and even, with a few broad shades
            float m = 0.35 * femNoise(p, 1.5, px) + femNoise(p, 140.0, px) + 0.7 * femStreaks(p, 3.0, 45.0, px);
            tint = vec3(1.0 + 0.22 * m);
            rough = 0.3 * m;`,
    },
    galvanized: {
        color: 0xb4bbc0,
        metalness: 0.55,
        roughness: 0.4,
        surface: `
            vec4 c = femCells(p * 45.0);
            float s = (c.w - 0.5) * femFade(45.0, px);
            tint = vec3(1.0 + 0.4 * s + 0.12 * femNoise(p, 2.0, px));
            rough = 0.3 * s;`,
    },
    corten: {
        color: 0x8a4a2b,
        metalness: 0.1,
        roughness: 0.85,
        surface: `
            float m = 0.5 + femFbm(p * vec3(1.0, 0.6, 1.0), 2.5, px) * 1.3;
            tint = mix(vec3(0.62, 0.52, 0.5), vec3(1.4, 1.25, 1.0), clamp(m, 0.0, 1.0));
            tint *= 1.0 + 0.35 * femNoise(p, 160.0, px);
            h = 0.0006 * femNoise(p, 160.0, px);`,
    },
    aluminium: {
        color: 0xc9ccd0,
        metalness: 0.6,
        roughness: 0.35,
        grain: true,
        surface: `
            float m = femStreaks(p, 2.0, 350.0, px) + 0.6 * femStreaks(p, 0.7, 60.0, px);
            tint = vec3(1.0 + 0.16 * m);
            rough = 0.3 * m;`,
    },
    copper: {
        color: 0xb8693d,
        metalness: 0.55,
        roughness: 0.4,
        surface: `
            float m = femFbm(p, 2.0, px);
            tint = vec3(1.0 + 0.5 * m);
            float patina = smoothstep(0.12, 0.32, m + 0.4 * femNoise(p, 12.0, px));
            tint = mix(tint, vec3(0.5, 1.15, 1.6), 0.55 * patina);
            rough = 0.35 * patina;`,
    },
    concrete: {
        color: 0xb3b0a9,
        metalness: 0.0,
        roughness: 0.92,
        surface: `
            float stains = femFbm(p, 0.8, px);
            float grit = femNoise(p, 70.0, px) + 0.8 * femNoise(p, 280.0, px);
            // the bubbles of the formwork
            vec4 c = femCells(p * 30.0);
            float hole = step(0.6, c.w) * (1.0 - smoothstep(0.05, 0.13, c.x)) * femFade(60.0, px);
            tint = vec3(1.0 + 0.9 * stains + 0.35 * grit) * (1.0 - 0.55 * hole);
            tint *= mix(vec3(1.0), vec3(1.03, 1.0, 0.95), clamp(0.5 + 2.0 * stains, 0.0, 1.0));
            h = 0.0005 * grit - 0.002 * hole;`,
    },
    brick: {
        color: 0xa3492f,
        metalness: 0.0,
        roughness: 0.9,
        surface: `
            #define PIECE vec2(0.25, 0.065)
            #define JOINT 0.011
            #define SHIFT(row) (0.5 * mod(row, 2.0))
            ${MASONRY}
            float grit = femNoise(p, 60.0, px) + 0.7 * femNoise(p, 250.0, px);
            vec3 body = vec3(1.0 + 0.6 * own + 0.35 * grit) * mix(vec3(1.0), vec3(1.0, 1.2, 1.25), 0.5 + own);
            tint = body;
            over = vec4(vec3(0.52, 0.49, 0.44) * (1.0 + 0.3 * grit), joint);
            h = -0.004 * joint + 0.0008 * grit;`,
    },
    stone: {
        color: 0xb5a88f,
        metalness: 0.0,
        roughness: 0.92,
        surface: `
            #define PIECE vec2(0.62, 0.3)
            #define JOINT 0.014
            #define SHIFT(row) femHash(vec3(row, 7.0, 1.0))
            ${MASONRY}
            float veins = femFbm(p, 5.0, px) + 0.35 * femNoise(p, 110.0, px);
            tint = vec3(1.0 + 0.35 * own + 0.7 * veins);
            over = vec4(vec3(0.4, 0.37, 0.32), joint);
            h = 0.006 * veins - 0.008 * joint;`,
    },
    asphalt: {
        color: 0x3d3e41,
        metalness: 0.0,
        roughness: 0.95,
        surface: `
            vec4 c = femCells(p * 95.0);
            float f = femFade(95.0, px);
            float grain = 1.0 - smoothstep(0.15, 0.5, c.x);
            tint = vec3(1.0 + f * (2.2 * grain * (c.w - 0.3)) + 0.5 * femFbm(p, 0.7, px) + 0.25 * femNoise(p, 300.0, px));
            h = 0.0025 * grain * f;`,
    },
    timber: {
        color: 0xb98a58,
        metalness: 0.0,
        roughness: 0.75,
        grain: true,
        surface: `
            vec2 w = femWood(p, vec2(0.13, 0.05), px);
            tint = mix(vec3(1.12, 1.1, 1.06), vec3(0.66, 0.56, 0.46), w.x) * (1.0 + 0.3 * w.y);
            tint *= 1.0 + 0.3 * femNoise(p * vec3(0.5, 1.0, 1.0), 2.0, px);
            h = 0.0003 * w.y;`,
    },
    glulam: {
        color: 0xcaa06a,
        metalness: 0.0,
        roughness: 0.7,
        grain: true,
        surface: `
            // laminations of 40 mm, each of another tree
            float k = p.y / 0.04;
            float which = floor(k);
            float seed = femHash(vec3(which, 2.0, 9.0));
            vec2 w = femWood(p + vec3(37.0 * seed, 0.0, 0.0), vec2(0.04 * which + 0.03 - 0.12 * seed, 0.1 * (seed - 0.5)), px);
            tint = mix(vec3(1.1, 1.08, 1.04), vec3(0.72, 0.62, 0.52), w.x) * (1.0 + 0.25 * w.y);
            tint *= 1.0 + 0.3 * (seed - 0.5) * femFade(25.0, px);
            float side = 0.5 - abs(fract(k) - 0.5);
            // (not on the faces that lie in the lamination)
            float glue = (1.0 - smoothstep(0.0, 0.03 + 0.7 * px / 0.04, side)) * femFade(25.0, px) * (1.0 - smoothstep(0.7, 0.95, n.y));
            tint *= 1.0 - 0.45 * glue;
            h = 0.0003 * w.y - 0.0005 * glue;`,
    },
    plywood: {
        color: 0xd2ab78,
        metalness: 0.0,
        roughness: 0.7,
        grain: true,
        surface: `
            // the wide figure of the peeled veneer
            float swirl = femFbm(p * vec3(0.35, 1.0, 1.0), 2.2, px) * 5.0;
            float figure = (0.5 + 0.5 * sin(6.2831853 * swirl * 2.2)) * femFade(20.0, px);
            float fibre = femStreaks(p, 3.0, 220.0, px);
            tint = mix(vec3(1.08, 1.07, 1.04), vec3(0.8, 0.72, 0.62), 0.75 * figure) * (1.0 + 0.3 * fibre);
            h = 0.0002 * fibre;`,
    },
    glass: {
        color: 0x6f9c98,
        metalness: 0.0,
        roughness: 0.08,
        opacity: 0.3,
        surface: ``,
    },
    rubber: {
        color: 0x26272a,
        metalness: 0.0,
        roughness: 0.88,
        surface: `
            float m = femNoise(p, 25.0, px) + femNoise(p, 260.0, px);
            tint = vec3(1.0 + 0.3 * m);
            h = 0.0004 * m;`,
    },
    plastic: {
        color: 0xd9dde2,
        metalness: 0.0,
        roughness: 0.38,
        surface: `
            float m = femNoise(p, 350.0, px);
            tint = vec3(1.0 + 0.05 * m + 0.05 * femNoise(p, 4.0, px));
            h = 0.0001 * m;`,
    },
    fabric: {
        color: 0xe9e6dc,
        metalness: 0.0,
        roughness: 0.8,
        surface: `
            vec2 q = 6.2831853 * 110.0 * (n.y > max(n.x, n.z) ? p.xz : n.x > n.z ? p.zy : p.xy);
            float weave = 0.5 * (sin(q.x) * sin(q.y)) * femFade(220.0, px);
            tint = vec3(1.0 + 0.22 * weave + 0.1 * femFbm(p, 1.2, px));
            h = 0.0005 * weave;`,
    },
    ground: {
        color: 0x7d6245,
        metalness: 0.0,
        roughness: 1.0,
        surface: `
            float m = femFbm(p, 1.1, px) + 0.5 * femFbm(p, 14.0, px);
            vec4 c = femCells(p * 16.0);
            float pebble = step(0.7, c.w) * (1.0 - smoothstep(0.18, 0.3, c.x)) * femFade(40.0, px);
            tint = vec3(1.0 + 0.8 * m) * mix(vec3(1.0), vec3(1.35, 1.45, 1.6), pebble);
            h = 0.006 * m + 0.006 * pebble;`,
    },
};

export const femMaterialGrain = (name: FemMaterialName): boolean => !!SPECS[name].grain;
export const femMaterialOpacity = (name: FemMaterialName | undefined): number => (name && SPECS[name].opacity) ?? 1;
export const femMaterialColor = (name: FemMaterialName | undefined): string => `#${new THREE.Color(name ? SPECS[name].color : 0xcccccc).getHexString()}`;

const FUNCTIONS = /* glsl */ `
    varying vec3 vFemTexture;
    uniform float femTextureScale;
    float femReliefHeight;
    float femHash(vec3 p) {
        p = fract(p * vec3(0.1031, 0.1030, 0.0973));
        p += dot(p, p.yxz + 33.33);
        return fract((p.x + p.y) * p.z);
    }
    vec3 femHash3(vec3 p) {
        p = fract(p * vec3(0.1031, 0.1030, 0.0973));
        p += dot(p, p.yxz + 33.33);
        return fract((p.xxy + p.yxx) * p.zyx);
    }
    // 1 while a pattern of f waves per metre is larger than the pixels, 0 when it is smaller
    float femFade(float f, float px) {
        return 1.0 - smoothstep(0.25, 0.8, f * px);
    }
    float femValue3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        vec2 e = vec2(0.0, 1.0);
        return mix(
            mix(mix(femHash(i), femHash(i + e.yxx), f.x), mix(femHash(i + e.xyx), femHash(i + e.yyx), f.x), f.y),
            mix(mix(femHash(i + e.xxy), femHash(i + e.yxy), f.x), mix(femHash(i + e.xyy), femHash(i + e.yyy), f.x), f.y),
            f.z);
    }
    // between -0.5 and 0.5
    float femNoise(vec3 p, float f, float px) {
        float fade = femFade(f, px);
        return fade > 0.0 ? fade * (femValue3(p * f) - 0.5) : 0.0;
    }
    float femFbm(vec3 p, float f, float px) {
        return 0.5 * femNoise(p, f, px) + 0.27 * femNoise(p + 5.1, 2.1 * f, px) + 0.15 * femNoise(p + 9.7, 4.3 * f, px) + 0.08 * femNoise(p + 2.3, 8.9 * f, px);
    }
    // long along x, thin across
    float femStreaks(vec3 p, float along, float across, float px) {
        float fade = femFade(across, px);
        return fade > 0.0 ? fade * (femValue3(p * vec3(along, across, across)) - 0.5) : 0.0;
    }
    // the nearest of some points spread at random: its distance, and (w) a number of its own
    vec4 femCells(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        float best = 9.0;
        vec3 which = vec3(0.0);
        for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
            vec3 o = vec3(float(x), float(y), float(z));
            vec3 d = o + femHash3(i + o) - f;
            float l = dot(d, d);
            if (l < best) { best = l; which = i + o; }
        }
        return vec4(sqrt(best), 0.0, 0.0, femHash(which + 17.0));
    }
    // the rings of a trunk along x with its heart at c: x how dark, y the fibre
    vec2 femWood(vec3 p, vec2 c, float px) {
        vec2 q = p.yz - c;
        vec3 slow = p * vec3(0.35, 1.0, 1.0);
        q += 0.05 * vec2(femValue3(slow * 2.0) - 0.5, femValue3(slow * 2.0 + 7.7) - 0.5);
        float r = length(q) * 70.0 + 0.8 * femValue3(p * vec3(1.0, 9.0, 9.0));
        float ring = fract(r);
        // spring wood, and the dark late wood at the end of the year
        float dark = smoothstep(0.3, 0.9, ring) * (1.0 - smoothstep(0.93, 1.0, ring));
        dark = mix(0.35, dark, femFade(70.0, px));
        return vec2(dark, femStreaks(p, 4.0, 260.0, px));
    }
`;

// (its own class of materials, not a texture: the scale and the colour change without compiling it again)
export class FemMaterial extends THREE.MeshStandardMaterial {
    readonly isFemMaterial = true;
    readonly femMaterial: FemMaterialName;
    readonly ownColor: THREE.Color;
    private readonly textureScale = { value: 1 };

    constructor(name: FemMaterialName) {
        const { color, metalness, roughness } = SPECS[name];
        super({ color, metalness, roughness, side: THREE.DoubleSide });
        this.femMaterial = name;
        this.ownColor = this.color.clone();
    }

    // the size of the pattern: 1, that of a model in metres
    setTextureScale(scale: number) {
        this.textureScale.value = scale;
    }

    customProgramCacheKey() {
        return `fem-${this.femMaterial}`;
    }

    onBeforeCompile(shader: THREE.WebGLProgramParametersWithUniforms) {
        shader.uniforms.femTextureScale = this.textureScale;
        shader.vertexShader = shader.vertexShader
            .replace("#include <common>", `#include <common>\nattribute vec3 ${FEM_TEXTURE};\nvarying vec3 vFemTexture;`)
            .replace("#include <begin_vertex>", `#include <begin_vertex>\nvFemTexture = ${FEM_TEXTURE};`);
        shader.fragmentShader = shader.fragmentShader
            .replace(
                "#include <common>",
                `#include <common>
                ${FUNCTIONS}
                void femSurface(vec3 p, vec3 n, float px, out vec3 tint, out vec4 over, out float rough, out float h) {
                    tint = vec3(1.0);
                    over = vec4(0.0);
                    rough = 0.0;
                    h = 0.0;
                    ${SPECS[this.femMaterial].surface}
                }`,
            )
            .replace(
                "#include <color_fragment>",
                `#include <color_fragment>
                vec3 femPoint = vFemTexture / femTextureScale;
                vec3 femDx = dFdx(femPoint);
                vec3 femDy = dFdy(femPoint);
                vec3 femNormal = cross(femDx, femDy);
                femNormal = abs(femNormal) / max(length(femNormal), 1e-30);
                vec3 femTint;
                vec4 femOver;
                float femRough;
                femSurface(femPoint, femNormal, max(length(femDx), length(femDy)), femTint, femOver, femRough, femReliefHeight);
                diffuseColor.rgb = mix(diffuseColor.rgb * max(femTint, 0.0), femOver.rgb, femOver.a);`,
            )
            .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + femRough, 0.04, 1.0);")
            .replace(
                "#include <normal_fragment_maps>",
                `#include <normal_fragment_maps>
                {
                    // the relief (as the bump maps of three.js), with the slope of the height in the scale of the texture
                    vec3 sx = normalize(dFdx(-vViewPosition)) * length(femDx);
                    vec3 sy = normalize(dFdy(-vViewPosition)) * length(femDy);
                    vec3 r1 = cross(sy, normal);
                    vec3 r2 = cross(normal, sx);
                    float det = dot(sx, r1) * faceDirection;
                    vec3 slope = sign(det) * (dFdx(femReliefHeight) * r1 + dFdy(femReliefHeight) * r2);
                    vec3 bumped = abs(det) * normal - slope;
                    if (dot(bumped, bumped) > 0.0) normal = normalize(bumped);
                }`,
            );
    }
}
