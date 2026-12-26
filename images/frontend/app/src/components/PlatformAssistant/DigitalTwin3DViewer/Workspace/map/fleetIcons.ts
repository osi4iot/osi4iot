// The icons of the subassets on a Map panel (fleet.ts): the one of each asset, in the colour of its folder or with its
// own ones, on a white circle with a ring of that of the folder. MapLibre takes them as pictures by their name; one that cannot be drawn is left out, and its subassets stay
// as points.
import { useEffect, useMemo, useState } from "react";
import { iconImage, iconLook } from "../../../../../tools/iconColors";
import type { Fleet } from "./fleet";

// the side of the pictures (px), that of iconImage; drawn at half of it or less, to be sharp on any screen
export const ICON_PX = 64;
const NAME = "fleet-icon-";
// those with colours of their own
const OWN = "fleet-own-";

const names = new Map<string, string>();
// the name of the picture of an icon: the same for the same SVG
export const iconName = (svg: string): string => {
    let name = names.get(svg);
    if (!name) {
        name = `${iconLook(svg).own ? OWN : NAME}${names.size + 1}`;
        names.set(svg, name);
    }
    return name;
};

// the name of an icon in a colour, as the features of the map say it
export const colouredIcon = (name: string, color: string): string => `${name}|${color}`;

// the picture of a coloured icon, from those of the shapes that are ready
export const colouredPicture = (id: string, shapes: IconPictures): ImageData | null => {
    const cut = id.indexOf("|");
    const shape = shapes.get(id.slice(0, cut));
    const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(id.slice(cut + 1));
    if (cut < 0 || !shape || !hex) return null;
    if (id.startsWith(OWN)) return shape;
    const rgb = [1, 2, 3].map((i) => parseInt(hex[i], 16));
    const data = new Uint8ClampedArray(shape.data);
    for (let i = 0; i < data.length; i += 4) data.set(rgb, i);
    return new ImageData(data, shape.width, shape.height);
};

const pictures = new Map<string, Promise<ImageData | null>>();

const draw = async (svg: string): Promise<ImageData | null> => {
    const url = iconImage(svg, "#ffffff", false);
    if (!url) return null;
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = ICON_PX;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, ICON_PX, ICON_PX);
    // of an icon of one colour only its shape counts (colouredPicture)
    return ctx.getImageData(0, 0, ICON_PX, ICON_PX);
};

const pictureOf = (svg: string): Promise<ImageData | null> => {
    let picture = pictures.get(svg);
    if (!picture) {
        picture = draw(svg).catch(() => null);
        pictures.set(svg, picture);
    }
    return picture;
};

export type IconPictures = ReadonlyMap<string, ImageData>;
const NONE: IconPictures = new Map();

// The shapes of the icons of a fleet, by their name, once they are all drawn
export const useIconPictures = (fleet: Fleet): IconPictures => {
    const [ready, setReady] = useState<IconPictures>(NONE);
    const icons = useMemo(() => [...new Set(fleet.assets.flatMap((a) => (a.icon ? [a.icon] : [])))].sort(), [fleet.assets]);
    // (the fleet changes with each position; its icons, hardly ever)
    const key = icons.map(iconName).join(",");
    useEffect(() => {
        if (icons.length === 0) {
            setReady(NONE);
            return;
        }
        let live = true;
        Promise.all(icons.map(async (svg) => [iconName(svg), await pictureOf(svg)] as const)).then((all) => {
            if (live) setReady(new Map(all.filter((entry): entry is readonly [string, ImageData] => entry[1] !== null)));
        });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return ready;
};
