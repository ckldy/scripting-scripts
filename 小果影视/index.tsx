import { Navigation, Script } from "scripting"
import { moduleManager } from "./core/moduleManager"
import { streamProxy } from "./core/streamProxy"
import { AppRoot } from "./views/AppRoot"

async function run() {
  await moduleManager.init()
  await Navigation.present({
    element: <AppRoot />,
  })
  streamProxy.closeAll()
  Script.exit()
}

run()
