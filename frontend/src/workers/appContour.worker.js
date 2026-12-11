import {createPackedContourHandler} from '../../external/autumnplot-gl-extensions/src/PackedContourHandler.js';
import {smoothContourInput, warmupContourSmoothing} from '../services/contourSmoothing.js';
self.onmessage = createPackedContourHandler({smooth: smoothContourInput, warmup: warmupContourSmoothing});
