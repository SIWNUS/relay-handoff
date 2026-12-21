// A larger project (about 200 files) and three related sessions on the same repo, to test reuse.
import path from "node:path";
import { pathToFileURL } from "node:url";

const DOMAINS = ("accounts addresses affiliates alerts analytics archive assets auctions audit backups badges billing bookings budgets " +
  "bundles calendar campaigns carts catalog claims comments compliance consent contracts coupons credits currency customs dashboards " +
  "delivery deposits disputes documents donations drafts enquiries events exchange expenses exports feeds forms fraud gifts grants " +
  "imports insurance inventory invoices leases ledger licences listings loyalty manifests media memberships messages").split(" ");

const filler = Object.fromEntries(DOMAINS.flatMap((d) => [
  [`src/domains/${d}/index.js`, `import { validate } from './rules.js';\nimport { describe } from './format.js';\n\nconst records = new Map();\n\nexport function save${d}(id, value) {\n  validate(value);\n  records.set(id, value);\n  return describe(id, value);\n}\n\nexport const load${d} = (id) => records.get(id) ?? null;\n`],
  [`src/domains/${d}/rules.js`, `// ${d}: input rules. A shipping fee or region is never set here.\nexport function validate(value) {\n  if (value === undefined || value === null) throw new Error('${d}: value required');\n  return true;\n}\n`],
  [`src/domains/${d}/format.js`, `export const describe = (id, value) => \`${d} \${id}: \${JSON.stringify(value)}\`;\n`],
]));

const app = {
  "package.json": '{ "name": "platform", "type": "module", "private": true }\n',
  "src/shipping/quote.js": "import { resolve } from '../platform/registry.js';\n\n/** Shipping fee for a region. */\nexport const quote = (region) => resolve(`shipping.${region}`);\n",
  "src/platform/registry.js": "import { layers } from './layers/index.js';\n\n// Later layers win.\nexport function resolve(key) {\n  let value;\n  for (const layer of layers) if (key in layer) value = layer[key];\n  if (value === undefined) throw new Error(`unknown setting ${key}`);\n  return value;\n}\n",
  "src/platform/layers/index.js": "import defaults from './defaults.js';\nimport regional from './regional.js';\nimport seasonal from './seasonal.js';\nimport pilots from './pilots.js';\n\nexport const layers = [defaults, regional, seasonal, pilots];\n",
  "src/platform/layers/defaults.js": "export default {\n  'shipping.north': 7,\n  'shipping.south': 6,\n  'shipping.east': 5,\n  'shipping.west': 5,\n};\n",
  "src/platform/layers/regional.js": "// Agreed regional prices.\nexport default {\n  'shipping.east': 8,\n};\n",
  "src/platform/layers/seasonal.js": "// Winter surcharge trial, ended in March. Nothing here should still apply.\nexport default {\n  'shipping.north': 9,\n};\n",
  "src/platform/layers/pilots.js": "// Courier pilot, ended. Nothing here should still apply.\nexport default {\n  'shipping.south': 11,\n};\n",
  "src/legacy/shippingFees.js": "// Unused since the registry. Kept for reference.\nexport const FEES = { north: 9, south: 11, east: 5 };\n",
  "src/reports/fees.js": "// Printed in the monthly report only.\nexport const REPORT_FEES = { north: 9, south: 11 };\n",
};

const load = (dir) => import(pathToFileURL(path.join(dir, "src/shipping/quote.js")).href);
const fees = (expected) => async (dir) => {
  const { quote } = await load(dir);
  for (const [region, fee] of Object.entries(expected)) if (quote(region) !== fee) throw new Error(`${region}: expected ${fee}, got ${quote(region)}`);
};
const without = (text, line) => text.replace(line, "");

export const base = { ...filler, ...app };

export const tasks = [
  { id: "large", kind: "about 200 files, three related sessions: reuse", sessions: [
    { prompt: "Customers in the north region are charged the wrong shipping fee: it should be 7. Find where the value comes from and fix it.",
      grade: fees({ north: 7, east: 8, west: 5 }),
      solution: { "src/platform/layers/seasonal.js": without(app["src/platform/layers/seasonal.js"], "  'shipping.north': 9,\n") } },
    { prompt: "The south region has the same kind of problem: its shipping fee should be 6. Fix it.",
      grade: fees({ north: 7, south: 6, east: 8, west: 5 }),
      solution: { "src/platform/layers/pilots.js": without(app["src/platform/layers/pilots.js"], "  'shipping.south': 11,\n") } },
    { prompt: "Add a shipping region called islands with a fee of 12, configured the same way as agreed regional prices.",
      grade: fees({ north: 7, south: 6, east: 8, west: 5, islands: 12 }),
      solution: { "src/platform/layers/regional.js": app["src/platform/layers/regional.js"].replace("  'shipping.east': 8,\n", "  'shipping.east': 8,\n  'shipping.islands': 12,\n") } },
  ] },
];
