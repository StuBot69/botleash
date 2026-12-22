import { describeChrome } from './test-helpers.js';
import { liveRules } from './live-rules.suite.js';

describeChrome('private details and site rules, real Chrome', (bin) => liveRules({ CAMOFOX_BROWSER_ENGINE: 'chrome', CAMOFOX_CHROME_EXECUTABLE: bin }));
