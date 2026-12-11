/** Registry of hand-maintained dynamical.org plotting dictionaries. */
import upperAir from './dynamicalUpperAir.js';
import surface from './dynamicalSurface.js';
import precipitation from './dynamicalPrecipitation.js';
import ensemble from './dynamicalEnsemble.js';

export default {
    ...upperAir,
    ...surface,
    ...precipitation,
    ...ensemble,
};
