// node grade.mjs <task> <session index> <repo dir> ; exit 0 = pass. Own process, so modules load fresh.
import { tasks } from "./tasks.mjs";

const [id, i, dir] = process.argv.slice(2);
await tasks.find((t) => t.id === id).sessions[Number(i)].grade(dir);
