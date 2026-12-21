// Phones get the 2k Earth textures: the 8k pair costs ~350 MB of GPU memory.
const smallScreen = window.matchMedia('(max-width: 768px), (pointer: coarse)').matches;

export const CONFIG = {
  supabase: {
    url: 'https://ahasvetuixvcvdyxgliz.supabase.co',
    publishableKey: 'sb_publishable_CUtgsiA_RvD11uwQZLF58w_IIVtbbAD'
  },
  orbit: {
    radius: 2.5,
    minRadius: 1.1,
    maxRadius: 5.0,
    minPhi: 0.05,
    maxPhi: Math.PI - 0.05,
    dragSensitivity: 0.005,
    damping: 0.95,
    clickSlop: 5 // px a press may move and still count as a click
  },
  marker: {
    base: 0.1,
    min: 0.08,
    max: 0.1,
    referenceRadius: 2.5
  },
  paths: {
    stickersJson: './data/stickers.json',
    earthDay: smallScreen ? './assets/materials/Day.jpg' : './assets/materials/Earth_8k.jpg',
    earthNight: smallScreen ? './assets/materials/Night.jpg' : './assets/materials/Night_8k.jpg',
    moon: './assets/materials/Moon.jpg',
    mars: './assets/materials/Mars.jpg',
    mapPointer: './assets/materials/MapPointer.png',
    sunMap:     './assets/materials/suntexture.jpg'
  }
};

