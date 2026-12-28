import { config } from "dotenv";
import { environmentFile } from "./installed";

// Imported before everything else, as modules can read the environment at once.
config({ path: environmentFile(), quiet: true });
