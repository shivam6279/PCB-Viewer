import { expose } from "comlink"
import { boardService } from "./board-service"

expose(boardService())
