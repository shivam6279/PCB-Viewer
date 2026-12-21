import "../../app/app.css"
import "./kicad-view.css"
import { createRoot } from "react-dom/client"
import { KicadView } from "./KicadView"

createRoot(document.getElementById("root")!).render(<KicadView />)
