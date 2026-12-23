import { describeCamoufoxEngine } from './test-helpers.js';
import { liveRules } from './live-rules.suite.js';

describeCamoufoxEngine('private details and site rules, real Camoufox', (bin) => liveRules({ CAMOUFOX_EXECUTABLE: bin }));
