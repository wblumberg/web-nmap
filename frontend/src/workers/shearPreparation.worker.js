import {prepareShearArrays} from '../services/prepareShearArrays.js';

self.onmessage = ({data}) => {
    try {
        const result = prepareShearArrays(data);
        self.postMessage(result, Object.values(result));
    } catch (error) {self.postMessage({error: error.message});}
};
