import { runWorker, type TableRoom } from '@perabel-hub/game-core';
import { execute } from './mighty/mighty.js';

await runWorker<TableRoom>('mighty', execute);
