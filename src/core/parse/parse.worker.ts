import { expose } from "comlink"
import { parseService } from "./parse-service"

expose(parseService())
