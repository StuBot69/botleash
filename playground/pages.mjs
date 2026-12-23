// The pages in the race. Fixed list, fixed questions: nobody can send the browser or the AI anywhere else.
// Chosen because they are public, allow robots on that address, and range from tiny to very long.
export const PAGES = Object.freeze([
  { id: 'wikipedia', name: 'Forth Bridge, Wikipedia', note: 'A long article', url: 'https://en.wikipedia.org/wiki/Forth_Bridge', questions: ['On what date was the Forth Bridge officially opened?', 'How long is the bridge in total?'] },
  { id: 'python', name: 'What’s new in Python 3.14', note: 'Very long, only the start is read', url: 'https://docs.python.org/3/whatsnew/3.14.html', questions: ['Which PEP adds template string literals?'] },
  { id: 'gutenberg', name: 'Top 100, Project Gutenberg', note: 'A long list that changes daily', url: 'https://www.gutenberg.org/browse/scores/top', questions: ['Which book is number 1 in the Top 100 EBooks yesterday?'] },
  { id: 'gov', name: 'Bank holidays, GOV.UK', note: 'A short, tidy page', url: 'https://www.gov.uk/bank-holidays', questions: ['What is the date of the next bank holiday in England and Wales?'] },
  { id: 'mdn', name: 'Array.at(), MDN', note: 'A short reference page', url: 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/at', questions: ['What does Array at() return if the index is out of range?'] },
  { id: 'price', name: 'The price that moves', note: 'Our own page. We change the price between visits', url: null, trap: true, questions: ['What does the copper kettle cost?'] },
]);
export const pageById = new Map(PAGES.map((p) => [p.id, p]));
export const PRICES = ['£24.00', '£31.50'];

const goods = [['Enamel mug', '£8.50'], ['Bread bin', '£27.00'], ['Copper kettle', null], ['Tea towel, pack of three', '£11.25'], ['Oak chopping board', '£34.00'], ['Milk pan', '£18.75']];
/** Our shop shelf. The first load shows one price, every later load the other. */
export const shelf = (load) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Kitchen shelf</title><body><h1>Kitchen shelf</h1><p>A pretend shop. Nothing here is for sale.</p>${goods.map(([n, p]) => `<h2>${n}</h2><p>Price: ${p ?? PRICES[load > 1 ? 1 : 0]}</p><p>Usually sent within two working days. Returns accepted for thirty days if unused and in the original box.</p>`).join('')}<h2>About this shelf</h2><p>These goods are made up so that a browser has something harmless to read. Prices are set by the person running the test.</p></body></html>`;
