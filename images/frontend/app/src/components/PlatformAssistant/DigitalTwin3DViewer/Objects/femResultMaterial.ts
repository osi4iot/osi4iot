// The material of the FEM results. Each vertex has the value of the result normalised to the colour scale (0 at its
// minimum, 1 at its maximum: the attribute femValue), and the GPU looks up the colour of each pixel in the table of the
// legend (a texture): the colours are continuous inside the triangles, and each one is a colour of the legend (mixing the
// colours of the vertices made a grid along the mesh, and tones that are not in the legend). The shading does not depend
// on the lights of the scene: the faces facing the camera have the colour of the legend, the others are darker (to 60 %),
// never lighter.
import * as THREE from "three";
import type Lut from "../Utils/Lut";

export const FEM_VALUE = "femValue";
// the darkest a face is, seen edgewise
export const FEM_SHADE_MIN = 0.6;

// The value normalised to the colour scale, between 0 and 1
export const femNormalized = (value: number, min: number, max: number): number => {
    if (!(max > min)) return 0;
    const a = (value - min) / (max - min);
    return a <= 0 || Number.isNaN(a) ? 0 : a >= 1 ? 1 : a;
};

// The table of colours as sRGB bytes, RGBA (the colours of the Lut are in the linear working space)
export const femLutBytes = (colors: THREE.Color[]): Uint8Array => {
    const out = new Uint8Array(4 * colors.length);
    const c = new THREE.Color();
    colors.forEach((color, i) => {
        c.copy(color).convertLinearToSRGB();
        out.set([Math.round(255 * c.r), Math.round(255 * c.g), Math.round(255 * c.b), 255], 4 * i);
    });
    return out;
};

const lutTexture = (colors: THREE.Color[]): THREE.DataTexture => {
    const texture = new THREE.DataTexture(femLutBytes(colors), colors.length, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    // decoded to linear when read, as the colours of the scene
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = false;
    texture.needsUpdate = true;
    return texture;
};

const vertexShader = /* glsl */ `
    attribute float femValue;
    // the curved interpolation (femCurved.ts): the same in the three vertices of a triangle
    attribute vec3 femCorners;
    attribute vec3 femEdgesA;
    // (w: 2 where the geometry has the curved interpolation; without the attribute, 1)
    attribute vec4 femEdgesB;
    varying float vFemValue;
    varying vec3 vBary;
    flat varying vec3 vCorners;
    flat varying vec3 vEdgesA;
    flat varying vec4 vEdgesB;
    varying vec3 vNormalView;
    varying vec3 vToCamera;
    #include <common>
    #include <logdepthbuf_pars_vertex>
    #include <clipping_planes_pars_vertex>
    void main() {
        vFemValue = femValue;
        // each triangle has its own three vertices, in order
        int k = gl_VertexID % 3;
        vBary = vec3(k == 0 ? 1.0 : 0.0, k == 1 ? 1.0 : 0.0, k == 2 ? 1.0 : 0.0);
        vCorners = femCorners;
        vEdgesA = femEdgesA;
        vEdgesB = femEdgesB;
        vNormalView = normalize(normalMatrix * normal);
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        vToCamera = -mvPosition.xyz;
        gl_Position = projectionMatrix * mvPosition;
        #include <logdepthbuf_vertex>
        #include <clipping_planes_vertex>
    }
`;

const fragmentShader = /* glsl */ `
    uniform sampler2D lut;
    uniform float lutSize;
    uniform float opacity;
    uniform vec3 emissive;
    uniform float shadeMin;
    varying float vFemValue;
    varying vec3 vBary;
    flat varying vec3 vCorners;
    flat varying vec3 vEdgesA;
    flat varying vec4 vEdgesB;
    varying vec3 vNormalView;
    varying vec3 vToCamera;
    #include <common>
    #include <logdepthbuf_pars_fragment>
    #include <clipping_planes_pars_fragment>
    // a cubic Bézier triangle (femCurved.ts, femCurvedValue)
    float curvedValue() {
        float u = vBary.x;
        float v = vBary.y;
        float w = vBary.z;
        float e = (vEdgesA.x + vEdgesA.y + vEdgesA.z + vEdgesB.x + vEdgesB.y + vEdgesB.z) / 6.0;
        float centre = e + (e - (vCorners.x + vCorners.y + vCorners.z) / 3.0) / 2.0;
        return vCorners.x * u * u * u + vCorners.y * v * v * v + vCorners.z * w * w * w
            + 3.0 * (vEdgesA.x * u * u * v + vEdgesA.y * u * v * v + vEdgesA.z * v * v * w
                + vEdgesB.x * v * w * w + vEdgesB.y * u * u * w + vEdgesB.z * u * w * w)
            + 6.0 * centre * u * v * w;
    }
    void main() {
        #include <clipping_planes_fragment>
        #include <logdepthbuf_fragment>
        // the centre of the first and last texels at 0 and 1
        // the curved interpolation where the geometry has it (femCurved.ts, setFemValues); if not, linear
        float value = vEdgesB.w > 1.5 ? curvedValue() : vFemValue;
        float u = (clamp(value, 0.0, 1.0) * (lutSize - 1.0) + 0.5) / lutSize;
        vec3 color = texture2D(lut, vec2(u, 0.5)).rgb;
        vec3 toCamera = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vToCamera);
        // both faces (a shell is seen from both sides)
        float facing = abs(dot(normalize(vNormalView), toCamera));
        color *= mix(shadeMin, 1.0, facing);
        gl_FragColor = vec4(min(color + emissive, 1.0), opacity);
        #include <colorspace_fragment>
    }
`;

// The material: opacity and emissive (the highlight) as those of the other materials of the viewer
export class FemResultMaterial extends THREE.ShaderMaterial {
    readonly isFemResultMaterial = true;
    emissive = new THREE.Color(0x000000);

    constructor(colors: THREE.Color[]) {
        super({
            uniforms: {
                lut: { value: lutTexture(colors) },
                lutSize: { value: colors.length },
                opacity: { value: 1 },
                emissive: { value: new THREE.Color(0x000000) },
                shadeMin: { value: FEM_SHADE_MIN },
            },
            vertexShader,
            fragmentShader,
            side: THREE.DoubleSide,
            transparent: true,
            // the colours of the legend: not tone mapped (it takes the bright ones towards white)
            toneMapped: false,
        });
    }

    // the colours of the result shown: another table only when its colour map is another one
    private mapname = "rainbow";
    setLut(lut: Lut) {
        if (lut.mapname === this.mapname) return;
        this.mapname = lut.mapname;
        (this.uniforms.lut.value as THREE.Texture).dispose();
        this.uniforms.lut.value = lutTexture(lut.lut);
        this.uniforms.lutSize.value = lut.lut.length;
    }

    // The viewer asks for an update at each frame (for the materials whose opacity or emissive it changes): here
    // they are uniforms, and the shader is only compiled again when the transparency changes
    private lastTransparent: boolean | undefined;
    set needsUpdate(value: boolean) {
        if (value && this.transparent !== this.lastTransparent) {
            this.lastTransparent = this.transparent;
            (this as unknown as { version: number }).version++;
        }
    }

    // the values set as in the other materials, before each draw
    onBeforeRender() {
        this.uniforms.opacity.value = this.opacity;
        (this.uniforms.emissive.value as THREE.Color).copy(this.emissive);
    }

    dispose() {
        (this.uniforms.lut.value as THREE.Texture).dispose();
        super.dispose();
    }
}
