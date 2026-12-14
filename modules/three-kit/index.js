// three.js로 3D를 그리는 게임의 공통 코드. three.js는 import하지 않고 필요한 곳에서 첫 인자(THREE)로 받습니다.
export { RenderStats, warmUp, waitForGpu } from './render-stats.js';
export { InstanceLayer, mergeShapes } from './instance-layer.js';
export { MeshBatch } from './mesh-batch.js';
export { OrderedMeshBatch } from './ordered-mesh-batch.js';
export { RigidBatch } from './rigid-batch.js';
export { PartList, mergeColored } from './merge-geometry.js';
export { replaceShaderChunk } from './shader-chunk.js';
export { createPoseCorrection } from './pose-correction.js';
export { PreloadRegistry } from './preload-registry.js';
