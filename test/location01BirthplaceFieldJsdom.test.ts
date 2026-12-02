/**
 * AURA-LOCATION-01 (63012) -- the shared birthplace field, mounted for real
 * (React + jsdom, fetch stubbed and recorded) in BOTH of its callers:
 *   - My People's PersonForm (Add and Edit, My People switched on), and
 *   - the user's own Birth Profile (BirthChartSection).
 * Covers built-in selection, village/town search, manual entry, the
 * search-unavailable fallback, editing and clearing a saved birthplace,
 * cancel without saving, time-zone correction, the latitude bound, and --
 * across every scenario -- that nothing writes the user's current location
 * or adds a saved custom place except the Birth Profile save route's own,
 * unchanged behaviour.
 *
 * Run with the automatic JSX runtime (BirthChartSection has no React import):
 *   TS_NODE_COMPILER_OPTIONS='{"jsx":"react-jsx"}' npx ts-node --project tsconfig.jsdom-tests.json test/location01BirthplaceFieldJsdom.test.ts
 */
import { React, mount, click, typeInto, act } from './jsdomReactHarness';

process.env.NEXT_PUBLIC_AURA_MY_PEOPLE = '1';
const { PersonForm } = require('../apps/web/components/PeopleView');
const { BirthChartSection } = require('../apps/web/components/BirthChartSection');
const { LATITUDE_OUT_OF_RANGE_MESSAGE, APPROXIMATE_SEARCH_MATCH_MESSAGE } = require('../apps/web/lib/locationEntry');
import { verifyClientSessionForTests } from './clientSessionTestSupport';
// I2-R9: the component under test runs inside a verified client session (Home's shell does this in the app).
verifyClientSessionForTests();

let allPassed = true;
function check(label: string, condition: boolean, detail?: unknown) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}${!condition && detail !== undefined ? ` -- ${JSON.stringify(detail)}` : ''}`);
  if (!condition) allPassed = false;
}

// ---- fetch stub ----
const PUTHUR = { displayName: 'Puthur, Palakkad, Kerala, India', cityName: 'Puthur', region: 'Kerala', country: 'India', latitude: 10.7681, longitude: 76.6566, timezone: 'Asia/Kolkata', confidence: 4 };
const KOTTARAKKARA = { displayName: 'Kottarakkara, Kollam, Kerala, India', cityName: 'Kottarakkara', region: 'Kerala', country: 'India', latitude: 9.0, longitude: 76.77, timezone: 'Asia/Kolkata', confidence: 8 };
const TROMSO = { displayName: 'Tromsø, Troms, Norway', cityName: 'Tromsø', region: 'Troms', country: 'Norway', latitude: 69.6492, longitude: 18.9553, timezone: 'Europe/Oslo', confidence: 9 };

const WITH_CHART = { id: 'p-priya', name: 'Priya', relationshipType: 'PARTNER', relationshipLabel: null, notes: null, birthDate: '1993-07-21T00:00:00.000Z', birthTime: '06:40', birthTimezone: 'Asia/Kolkata', birthCityName: 'Chennai', birthLatitude: 13.0827, birthLongitude: 80.2707, hasChartDetails: true, occasions: [], natalContext: null };
const WITH_VILLAGE = { ...WITH_CHART, id: 'p-anu', name: 'Anu', birthCityName: 'Puthur', birthLatitude: 10.7681, birthLongitude: 76.6566 };

let searchMode: 'ok' | 'unavailable' | 'error' = 'ok';
let natalCityName = 'Chennai';
const calls: Array<{ url: string; method: string; body: any }> = [];
const headers = (h: Record<string, string>) => ({ get: (name: string) => h[name.toLowerCase()] ?? null });
(global as any).fetch = async (url: string, init: any) => {
  const method = init?.method ?? 'GET';
  calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : undefined });
  const reply = (status: number, body: unknown, h: Record<string, string> = {}) => ({ ok: status >= 200 && status < 300, status, headers: headers(h), json: async () => body });
  if (url === '/api/cities/custom' && method === 'GET') return reply(200, []);
  if (url.startsWith('/api/location/search?')) {
    if (searchMode === 'unavailable') return reply(503, { error: 'Location search is not available right now.', configured: false });
    if (searchMode === 'error') return reply(502, { error: 'Location search is temporarily unavailable. Please try again or enter your location manually.' });
    const q = decodeURIComponent(url.split('q=')[1] ?? '').toLowerCase();
    if (q.startsWith('puth')) return reply(200, { results: [PUTHUR] });
    if (q.startsWith('kotta')) return reply(200, { results: [KOTTARAKKARA] });
    if (q.startsWith('trom')) return reply(200, { results: [TROMSO] });
    return reply(200, { results: [] });
  }
  if (url === `/api/people/${WITH_CHART.id}` && method === 'GET') return reply(200, WITH_CHART, { 'x-aura-my-people': 'enabled' });
  if (url === `/api/people/${WITH_VILLAGE.id}` && method === 'GET') return reply(200, WITH_VILLAGE, { 'x-aura-my-people': 'enabled' });
  if (url === '/api/people' && method === 'POST') return reply(201, { id: 'p-new' });
  if (url.startsWith('/api/people/') && method === 'PATCH') return reply(200, {});
  if (url === '/api/panchang/natal-chart') return reply(200, { birthDate: '1990-01-15', birthTime: '05:30', birthCityName: natalCityName, janmaRashi: 'Mesha', janmaNakshatra: 'Ashwini', chart: [], taraBala: { taraNumber: 1, name: 'Janma', favorable: true, todayNakshatraName: 'Ashwini' } });
  if (url === '/api/panchang/transits') return reply(200, []);
  if (url === '/api/users/birth-profile' && method === 'PATCH') return reply(200, { ok: true });
  return reply(404, {});
};

// ---- helpers ----
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const flush = () => wait(0);
const buttons = (root: HTMLElement) => Array.from(root.querySelectorAll('button')) as HTMLButtonElement[];
const buttonByText = (root: HTMLElement, text: string) => buttons(root).find((b) => b.textContent?.trim() === text);
const text = (root: HTMLElement) => root.textContent ?? '';
const submit = (form: HTMLFormElement) => act(async () => { form.dispatchEvent(new (window as any).Event('submit', { bubbles: true, cancelable: true })); await new Promise((r) => setTimeout(r, 0)); });
async function choose(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(select, value);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
const inputByPlaceholder = (root: HTMLElement, placeholder: string) => root.querySelector(`input[placeholder="${placeholder}"]`) as HTMLInputElement;
async function searchFor(root: HTMLElement, selectId: string, query: string) {
  await choose(root.querySelector(`#${selectId}`) as HTMLSelectElement, '__search_or_add__');
  await typeInto(root.querySelector(`#${selectId}-search`) as HTMLInputElement, query);
  await wait(450); // the 400 ms debounce
  await flush();
}
const resultButton = (root: HTMLElement, cityName: string) => buttons(root).find((b) => b.getAttribute('role') === 'listitem' && b.textContent?.startsWith(cityName));
const writesOutsideForm = () => calls.filter((c) => c.url === '/api/users/location' || (c.url === '/api/cities/custom' && c.method !== 'GET'));
const lastCall = (pred: (c: { url: string; method: string }) => boolean) => calls.filter(pred).pop();

async function mountAdd() {
  let cancelled = false;
  const h = await mount(React.createElement(PersonForm, { mode: 'ADD', onSaved: () => {}, onCancel: () => { cancelled = true; }, myPeopleEffective: true, serverEnabled: true }));
  await flush();
  return { h, root: h.container, wasCancelled: () => cancelled };
}
async function mountEdit(personId: string) {
  const h = await mount(React.createElement(PersonForm, { mode: 'EDIT', personId, onSaved: () => {}, onCancel: () => {}, myPeopleEffective: true, serverEnabled: true }));
  await flush();
  await flush();
  return { h, root: h.container };
}
async function fillChart(root: HTMLElement, name = 'Lakshmi') {
  await typeInto(root.querySelector('#person-name') as HTMLInputElement, name);
  await typeInto(root.querySelector('#person-birth-date') as HTMLInputElement, '1988-03-04');
  await typeInto(root.querySelector('#person-birth-time') as HTMLInputElement, '07:15');
}

async function main() {
  // ===== My People: Add =====
  {
    const { h, root } = await mountAdd();
    const city = root.querySelector('#person-birth-city') as HTMLSelectElement;
    check('MP add: built-in and saved places stay as quick choices, plus "No location" and "Search or add another place…"', Array.from(city.options).some((o) => o.value === 'Chennai') && Array.from(city.options).some((o) => o.textContent === 'No location') && Array.from(city.options).some((o) => o.textContent === 'Search or add another place…'));
    await choose(city, 'Chennai');
    check('MP add: choosing a built-in city fills in its time zone', (root.querySelector('#person-birth-timezone') as HTMLSelectElement).value === 'Asia/Kolkata');
    await fillChart(root);
    await submit(root.querySelector('form') as HTMLFormElement);
    const post = lastCall((c) => c.url === '/api/people' && c.method === 'POST');
    check('MP add: a built-in city saves its own name and coordinates', post?.body.birthCityName === 'Chennai' && post.body.birthLatitude === 13.0827 && post.body.birthLongitude === 80.2707 && post.body.birthTimezone === 'Asia/Kolkata', post?.body);
    await h.unmount();
  }
  {
    const { h, root } = await mountAdd();
    const before = calls.length;
    await searchFor(root, 'person-birth-city', 'Puthur');
    check('MP search: a village search calls only the read-only search route', calls.slice(before).every((c) => c.method === 'GET' && c.url.startsWith('/api/location/search?')) && calls.slice(before).length === 1, calls.slice(before));
    check('MP search: the village appears with its region, flagged approximate, with OpenCage attribution', Boolean(resultButton(root, 'Puthur')) && /Palakkad|Kerala, India/.test(text(root)) && /Approximate match/.test(text(root)) && /Search powered by/.test(text(root)));
    const searchInput = root.querySelector('#person-birth-city-search') as HTMLInputElement;
    const enter = new (window as any).KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => { searchInput.dispatchEvent(enter); });
    check('MP search: Enter in the search box never submits the person form', enter.defaultPrevented === true && !calls.slice(before).some((c) => c.method === 'POST'));
    await click(resultButton(root, 'Puthur')!);
    const city = root.querySelector('#person-birth-city') as HTMLSelectElement;
    check('MP search: picking a result selects it (coordinates and time zone filled automatically)', city.value === '__chosen_place__' && (root.querySelector('#person-birth-timezone') as HTMLSelectElement).value === 'Asia/Kolkata' && /10\.7681, 76\.6566/.test(text(root)));
    check('MP search: the low-confidence match keeps the approximate disclosure', text(root).includes(APPROXIMATE_SEARCH_MATCH_MESSAGE.replace(/--/g, '--')));
    check('MP search: picking a result writes nothing', calls.slice(before).every((c) => c.method === 'GET'));
    await choose(root.querySelector('#person-birth-timezone') as HTMLSelectElement, 'Asia/Colombo');
    await fillChart(root, 'Anjali');
    await submit(root.querySelector('form') as HTMLFormElement);
    const post = lastCall((c) => c.url === '/api/people' && c.method === 'POST');
    check('MP search: saving sends the found place with the CORRECTED time zone', post?.body.birthCityName === 'Puthur' && post.body.birthLatitude === 10.7681 && post.body.birthLongitude === 76.6566 && post.body.birthTimezone === 'Asia/Colombo', post?.body);
    await h.unmount();
  }
  {
    const { h, root } = await mountAdd();
    await searchFor(root, 'person-birth-city', 'Kottarakkara');
    await click(resultButton(root, 'Kottarakkara')!);
    check('MP search: a confident town match is not flagged approximate', !text(root).includes(APPROXIMATE_SEARCH_MATCH_MESSAGE) && /Kottarakkara — Kerala, India/.test(text(root)));
    await h.unmount();
  }
  {
    const { h, root } = await mountAdd();
    await searchFor(root, 'person-birth-city', 'Tromso');
    await click(resultButton(root, 'Tromsø')!);
    check('MP latitude bound: a place beyond 66.5° is refused with a clear message and not chosen', text(root).includes(LATITUDE_OUT_OF_RANGE_MESSAGE) && (root.querySelector('#person-birth-city') as HTMLSelectElement).value === '');
    await h.unmount();
  }
  {
    const { h, root } = await mountAdd();
    await choose(root.querySelector('#person-birth-city') as HTMLSelectElement, '__search_or_add__');
    await click(buttonByText(root, 'Add location manually')!);
    check('MP manual: the open manual fields never block the person form\'s own Save (not marked required)', Array.from(root.querySelectorAll('[data-testid="birthplace-panel"] input')).every((i) => !(i as HTMLInputElement).required));
    await typeInto(inputByPlaceholder(root, 'e.g. Kollam'), 'Kizhakkumuri');
    await typeInto(inputByPlaceholder(root, '8.8932'), '70.1');
    await typeInto(inputByPlaceholder(root, '76.6141'), '76.2 E');
    await typeInto(inputByPlaceholder(root, 'Asia/Kolkata'), 'Asia/Kolkata');
    await click(buttonByText(root, 'Use this place')!);
    check('MP manual: a latitude beyond the Panchang bound is refused in the form, nothing chosen', /Latitude must be between -66\.5 and 66\.5/.test(text(root)) && (root.querySelector('#person-birth-city') as HTMLSelectElement).value === '');
    await typeInto(inputByPlaceholder(root, '8.8932'), '10.5 N');
    await click(buttonByText(root, 'Use this place')!);
    check('MP manual: a valid manual place is chosen with its typed time zone', (root.querySelector('#person-birth-city') as HTMLSelectElement).value === '__chosen_place__' && (root.querySelector('#person-birth-timezone') as HTMLSelectElement).value === 'Asia/Kolkata' && /Kizhakkumuri/.test(text(root)));
    await fillChart(root, 'Devi');
    await submit(root.querySelector('form') as HTMLFormElement);
    const post = lastCall((c) => c.url === '/api/people' && c.method === 'POST');
    check('MP manual: saving sends the manual name and parsed coordinates', post?.body.birthCityName === 'Kizhakkumuri' && post.body.birthLatitude === 10.5 && post.body.birthLongitude === 76.2 && post.body.birthTimezone === 'Asia/Kolkata', post?.body);
    await h.unmount();
  }
  {
    searchMode = 'unavailable';
    const { h, root } = await mountAdd();
    await searchFor(root, 'person-birth-city', 'Puthur');
    check('fallback: with search unavailable (no OpenCage key) a friendly message offers manual entry', /Place search isn't available right now\. You can still add the place manually\./.test(text(root)) && Boolean(buttonByText(root, 'Add location manually')));
    searchMode = 'error';
    await typeInto(root.querySelector('#person-birth-city-search') as HTMLInputElement, 'Puthu');
    await wait(450);
    await flush();
    check('fallback: a provider error shows the server message and keeps manual entry', /Location search is temporarily unavailable/.test(text(root)) && Boolean(buttonByText(root, 'Add location manually')));
    searchMode = 'ok';
    await h.unmount();
  }
  {
    const { h, root, wasCancelled } = await mountAdd();
    const before = calls.length;
    await choose(root.querySelector('#person-birth-city') as HTMLSelectElement, 'Chennai');
    await searchFor(root, 'person-birth-city', 'Puthur');
    await click(buttonByText(root, 'Cancel')!); // the panel's Cancel
    check('cancel: cancelling search keeps the earlier choice and closes the panel', (root.querySelector('#person-birth-city') as HTMLSelectElement).value === 'Chennai' && !root.querySelector('[data-testid="birthplace-panel"]'));
    await click(buttons(root).filter((b) => b.textContent?.trim() === 'Cancel').pop()!); // the form's Cancel
    check('cancel: cancelling the form sends nothing but the read-only search', wasCancelled() && calls.slice(before).every((c) => c.method === 'GET'));
    await h.unmount();
  }

  // ===== My People: Edit =====
  {
    const { h, root } = await mountEdit(WITH_CHART.id);
    const city = root.querySelector('#person-birth-city') as HTMLSelectElement;
    check('MP edit: the saved birthplace is shown as the selection', city.value === '__saved_location__' && /Chennai \(saved\)/.test(city.options[city.selectedIndex]?.textContent ?? ''));
    await typeInto(root.querySelector('#person-relationship-label') as HTMLInputElement, 'Best friend');
    await submit(root.querySelector('form') as HTMLFormElement);
    const patch = lastCall((c) => c.method === 'PATCH');
    check('MP edit: editing an unrelated field sends no birth fields (saved birthplace preserved)', patch?.url === `/api/people/${WITH_CHART.id}` && patch.body.relationshipLabel === 'Best friend' && !Object.keys(patch.body).some((k) => k.startsWith('birth')), patch?.body);
    await h.unmount();
  }
  {
    const { h, root } = await mountEdit(WITH_CHART.id);
    await searchFor(root, 'person-birth-city', 'Kottarakkara');
    await click(resultButton(root, 'Kottarakkara')!);
    await submit(root.querySelector('form') as HTMLFormElement);
    const patch = lastCall((c) => c.method === 'PATCH');
    check('MP edit: changing the birthplace by search sends the full chart with the new place', patch?.body.birthCityName === 'Kottarakkara' && patch.body.birthLatitude === 9.0 && patch.body.birthLongitude === 76.77 && patch.body.birthDate === '1993-07-21' && patch.body.birthTime === '06:40' && patch.body.birthTimezone === 'Asia/Kolkata', patch?.body);
    await h.unmount();
  }
  {
    const { h, root } = await mountEdit(WITH_CHART.id);
    await choose(root.querySelector('#person-birth-city') as HTMLSelectElement, '');
    await submit(root.querySelector('form') as HTMLFormElement);
    const patch = lastCall((c) => c.method === 'PATCH');
    check('MP edit: "No location" clears the birthplace (chart sent without city or coordinates, time zone kept)', patch?.body.birthTimezone === 'Asia/Kolkata' && !('birthCityName' in patch.body) && !('birthLatitude' in patch.body) && !('birthLongitude' in patch.body), patch?.body);
    await h.unmount();
  }
  {
    const { h, root } = await mountEdit(WITH_VILLAGE.id);
    const city = root.querySelector('#person-birth-city') as HTMLSelectElement;
    check('MP edit: a saved searched village shows as "Puthur (saved)"', /Puthur \(saved\)/.test(city.options[city.selectedIndex]?.textContent ?? ''));
    await typeInto(root.querySelector('#person-name') as HTMLInputElement, 'Anu K');
    await submit(root.querySelector('form') as HTMLFormElement);
    const patch = lastCall((c) => c.method === 'PATCH');
    check('MP edit: renaming a person with a village birthplace leaves the birthplace untouched', patch?.url === `/api/people/${WITH_VILLAGE.id}` && patch.body.name === 'Anu K' && !Object.keys(patch.body).some((k) => k.startsWith('birth')), patch?.body);
    await h.unmount();
  }
  check('My People never writes the current location or a saved custom place', writesOutsideForm().length === 0, writesOutsideForm());

  // ===== Own Birth Profile =====
  const openBirthEdit = async () => {
    const h = await mount(React.createElement(BirthChartSection));
    await flush();
    await flush();
    await click(buttonByText(h.container, 'Edit')!);
    return { h, root: h.container, form: () => h.container.querySelector('form') as HTMLFormElement };
  };
  {
    const { h, root, form } = await openBirthEdit();
    const city = root.querySelector('#birth-profile-city') as HTMLSelectElement;
    check('BP: the saved birthplace is selected; built-in places and search are offered', city.value === 'Chennai' && Array.from(city.options).some((o) => o.textContent === 'Search or add another place…'));
    await submit(form());
    const patch = lastCall((c) => c.url === '/api/users/birth-profile');
    check('BP: saving without changes keeps the existing behaviour (the saved city and its coordinates)', patch?.body.birthCityName === 'Chennai' && patch.body.birthLatitude === 13.0827 && patch.body.birthTimezone === 'Asia/Kolkata' && patch.body.birthDate === '1990-01-15', patch?.body);
    await h.unmount();
  }
  {
    const { h, root, form } = await openBirthEdit();
    await searchFor(root, 'birth-profile-city', 'Puthur');
    await click(resultButton(root, 'Puthur')!);
    const tz = root.querySelector('#birth-profile-city-timezone') as HTMLInputElement;
    check('BP search: the chosen village shows an editable birth time zone, filled from the result', tz?.value === 'Asia/Kolkata' && text(root).includes(APPROXIMATE_SEARCH_MATCH_MESSAGE));
    await typeInto(tz, 'Mars/Base');
    const before = calls.length;
    await submit(form());
    check('BP: an invalid corrected time zone is refused before any request', /Choose a valid (birth )?time zone/.test(text(root)) && !calls.slice(before).some((c) => c.method === 'PATCH'));
    await typeInto(root.querySelector('#birth-profile-city-timezone') as HTMLInputElement, 'Asia/Colombo');
    await submit(form());
    await flush();
    const patch = lastCall((c) => c.url === '/api/users/birth-profile');
    check('BP search: saving sends the village with its coordinates and the CORRECTED time zone', patch?.body.birthCityName === 'Puthur' && patch.body.birthLatitude === 10.7681 && patch.body.birthLongitude === 76.6566 && patch.body.birthTimezone === 'Asia/Colombo', patch?.body);
    check('BP search: saved places are reloaded after the save (the route keeps the own birthplace there)', calls.slice(before).filter((c) => c.url === '/api/cities/custom' && c.method === 'GET').length >= 1);
    await h.unmount();
  }
  {
    const { h, root } = await openBirthEdit();
    const before = calls.length;
    await choose(root.querySelector('#birth-profile-city') as HTMLSelectElement, '__search_or_add__');
    await click(buttonByText(root, 'Add location manually')!);
    await typeInto(inputByPlaceholder(root, 'e.g. Kollam'), 'Kizhakkumuri');
    await typeInto(inputByPlaceholder(root, '8.8932'), '10.5');
    await typeInto(inputByPlaceholder(root, '76.6141'), '76.2');
    await typeInto(inputByPlaceholder(root, 'Asia/Kolkata'), 'Asia/Kolkata');
    await click(buttonByText(root, 'Use this place')!);
    check('BP manual: a manual place is chosen', /Kizhakkumuri/.test(text(root)) && (root.querySelector('#birth-profile-city') as HTMLSelectElement).value === '__chosen_place__');
    await click(buttonByText(root, 'Cancel')!); // the header's Edit/Cancel toggle
    check('BP cancel: cancelling the edit sends nothing', !calls.slice(before).some((c) => c.method !== 'GET'));
    await click(buttonByText(root, 'Edit')!);
    check('BP cancel: reopening shows the saved birthplace again, not the discarded one', (root.querySelector('#birth-profile-city') as HTMLSelectElement).value === 'Chennai' && !/Kizhakkumuri/.test(text(root)));
    await h.unmount();
  }
  {
    natalCityName = 'Atlantis';
    const { h, root, form } = await openBirthEdit();
    const city = root.querySelector('#birth-profile-city') as HTMLSelectElement;
    check('BP: a saved name missing from the place list is still shown as selected (never silently swapped)', city.value === 'Atlantis');
    const before = calls.length;
    await submit(form());
    check('BP: saving an unresolvable saved name is refused instead of saving the first city in the list', /couldn't find "Atlantis"/.test(text(root)) && !calls.slice(before).some((c) => c.method === 'PATCH'));
    natalCityName = 'Chennai';
    await h.unmount();
  }
  check('Birth Profile never writes the current location or POSTs a custom place (only its own save route)', writesOutsideForm().length === 0, writesOutsideForm());

  // ===== mobile usability (touch targets) =====
  {
    const { h, root } = await mountAdd();
    await searchFor(root, 'person-birth-city', 'Puthur');
    const panelButtons = Array.from(root.querySelectorAll('[data-testid="birthplace-panel"] button')) as HTMLButtonElement[];
    check('mobile: every result and panel action is a 44 px touch target', panelButtons.length >= 3 && panelButtons.every((b) => b.style.minHeight === '44px'), panelButtons.map((b) => [b.textContent, b.style.minHeight]));
    await h.unmount();
  }

  if (!allPassed) {
    console.error('\nSOME AURA-LOCATION-01 BIRTHPLACE FIELD CHECKS FAILED');
    process.exit(1);
  }
  console.log('\nALL AURA-LOCATION-01 BIRTHPLACE FIELD CHECKS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
