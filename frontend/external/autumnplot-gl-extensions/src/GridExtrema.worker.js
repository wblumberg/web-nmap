import {findGridExtrema} from './GridExtrema.js';
self.onmessage = ({data: {id, values, ni, nj, options}}) => {
    try {self.postMessage({id, result: findGridExtrema(values, ni, nj, options)});}
    catch (error) {self.postMessage({id, error: error.message});}
};
