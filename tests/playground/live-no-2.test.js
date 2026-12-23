import { sayNo } from './say-no.js';
import { WAYS } from '../../playground/ways.mjs';
sayNo(9451, WAYS.filter((_, i) => i % 2 === 1));
