export type QualityName = 'low' | 'medium' | 'high';

export interface Quality {
  name: QualityName;
  pixelRatio: number;
  antialias: boolean;
  shadows: boolean;
  shadowMapSize: number;
  terrainStep: 1 | 2;
  maxParticles: number;
  treeShadows: boolean;
  drawDistance: number;
}

export function getQuality(name: QualityName): Quality {
  const dpr = window.devicePixelRatio || 1;
  switch (name) {
    case 'low':
      return { name, pixelRatio: Math.min(dpr, 1) * 0.8, antialias: false, shadows: false, shadowMapSize: 0, terrainStep: 2, maxParticles: 700, treeShadows: false, drawDistance: 1800 };
    case 'high':
      return { name, pixelRatio: Math.min(dpr, 2), antialias: true, shadows: true, shadowMapSize: 2048, terrainStep: 1, maxParticles: 3500, treeShadows: true, drawDistance: 4000 };
    default:
      return { name: 'medium', pixelRatio: Math.min(dpr, 1.25), antialias: true, shadows: true, shadowMapSize: 1024, terrainStep: 1, maxParticles: 1800, treeShadows: false, drawDistance: 3000 };
  }
}
