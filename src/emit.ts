import type {
  App,
  ComponentInternalInstance,
  ComponentOptions,
  ComponentPublicInstance,
  devtools
} from 'vue'
import { setDevtoolsHook } from 'vue'
import domEvents from './constants/dom-events'
import { getGlobalThis } from './utils'

type Events<T = unknown> = Record<number, Record<string, T[]>>

const enum DevtoolsHooks {
  // Confirms that Vue's DevTools hook is reporting events for this app.
  APP_INIT = 'app:init',
  // Reports a component's emit() call, not a native DOM event.
  COMPONENT_EMIT = 'component:emit'
}

const events: Events = {}
const recordedUidsByRoot = new Map<number, Set<number>>()
type VaporEventState = {
  // Set when the hook receives app:init for this mount. Keep it after unmount
  // so emitted() returns empty history rather than throwing.
  supported: boolean
  // Maps event names to argument lists. Unset on unmount to stop recording.
  history?: Map<string, unknown[][]>
}
const vaporEvents = new WeakMap<App, VaporEventState>()

export function emitted<T = unknown>(
  vm: ComponentPublicInstance,
  eventName?: string
): undefined | T[] | Record<string, T[]> {
  const cid = vm.$.uid

  const vmEvents: Record<string, T[]> = (events as Events<T>)[cid] || {}
  if (eventName) {
    return vmEvents ? vmEvents[eventName] : undefined
  }

  return vmEvents
}

export function emittedVapor<T>(app: App, eventName?: string) {
  const state = vaporEvents.get(app)
  if (!state?.supported) {
    throw new Error(
      'Vapor emitted() requires a Vue development build or a production build with DevTools enabled; assert against listener props instead'
    )
  }

  const { history } = state
  if (eventName !== undefined) {
    const calls = history?.get(eventName)
    return calls as T[] | undefined
  }
  const allEvents = Object.fromEntries(history ?? [])
  return allEvents as Record<string, T[]>
}

export function listenToVaporNativeEvents(app: App, roots: Node[]) {
  const state = vaporEvents.get(app)
  if (!state?.supported) return

  // The app retains the root definition, even though its generic type omits emits.
  const { emits } = app._component as ComponentOptions
  const cleanUpCallbacks = listenToNativeEvents(roots, emits, (name, args) => {
    if (state.history) recordVaporEvent(state.history, name, args)
  })
  if (cleanUpCallbacks.length) {
    app.onUnmount(() => cleanUpCallbacks.forEach(cleanUp => cleanUp()))
  }
}

export const attachEmitListener = (vaporApp?: App) => {
  if (vaporApp) {
    const state: VaporEventState = { supported: false, history: new Map() }
    vaporEvents.set(vaporApp, state)
    vaporApp.onUnmount(() => {
      state.history = undefined
    })
  }
  setDevtoolsHook(createDevTools(), {})
}

export function listenToNativeEvents(
  rootNodes: readonly Node[],
  declaredEmits: ComponentPublicInstance['$options']['emits'],
  record: (event: string, args: unknown[]) => void
): Array<() => void> {
  const emits = declaredEmits
    ? // if emits is declared as an array
      Array.isArray(declaredEmits)
      ? // use it
        declaredEmits
      : // otherwise it's declared as an object
        // and we only need the keys
        Object.keys(declaredEmits)
    : []

  const elementRoots = rootNodes.filter(
    (node): node is Element => node instanceof Element
  )
  if (elementRoots.length !== 1) {
    return []
  }
  const element = elementRoots[0]!
  const cleanUpCallbacks: Array<() => void> = []
  for (const eventName of Object.keys(domEvents)) {
    // if a component includes events in 'emits' with the same name as native
    // events, the native events with that name should be ignored
    // @see https://github.com/vuejs/rfcs/blob/master/active-rfcs/0030-emits-option.md#fallthrough-control
    if (emits.includes(eventName)) continue

    const eventListener: EventListener = (...args) => {
      record(eventName, args)
    }
    element.addEventListener(eventName, eventListener)
    cleanUpCallbacks.push(() => {
      element.removeEventListener(eventName, eventListener)
    })
  }
  return cleanUpCallbacks
}

function captureDevtoolsEvent(eventType: string, payload: any[]) {
  const [app, source, event, args] = payload
  const state = vaporEvents.get(app)
  if (eventType === DevtoolsHooks.APP_INIT) {
    // Vue only sends this notification in builds that also report emits.
    if (state) state.supported = true
  } else if (eventType === DevtoolsHooks.COMPONENT_EMIT) {
    if (!state) return recordEvent(source, event, args)
    const { history } = state
    // Ignore descendants and stop recording as soon as unmount clears history.
    if (!history || source !== source.root) return
    recordVaporEvent(history, event, args)
  }
}

function recordVaporEvent(
  history: Map<string, unknown[][]>,
  event: string,
  args: unknown[]
) {
  // Each event contributes one argument list, even if the payload is repeated.
  let calls = history.get(event)
  if (!calls) history.set(event, (calls = []))
  calls.push(args)
}

// devtools hook only catches Vue component custom events,
// and forwards to the global devtools hook if there is one
function createDevTools(): any {
  return {
    emit(eventType, ...payload) {
      captureDevtoolsEvent(eventType, payload)
      getGlobalThis().__VUE_DEVTOOLS_GLOBAL_HOOK__?.emit?.(
        eventType,
        ...payload
      )
    },
    cleanupBuffer(component) {
      const hook = getGlobalThis().__VUE_DEVTOOLS_GLOBAL_HOOK__
      // Vue only emits `component:removed` to hooks implementing cleanupBuffer
      return hook?.cleanupBuffer ? hook.cleanupBuffer(component) : true
    }
  } as Partial<typeof devtools>
}

export const recordEvent = (
  vm: ComponentInternalInstance,
  event: string,
  args: unknown[]
): void => {
  // See captureDevtoolsEvent for native Vapor root emit tracking.
  if ('vapor' in vm || 'vapor' in vm.root) return

  // Functional component wrapper creates a parent component
  let wrapperVm = vm
  while (typeof wrapperVm?.type === 'function')
    wrapperVm = wrapperVm.parent as ComponentInternalInstance

  const cid = wrapperVm.uid
  const rootCid = wrapperVm.root.uid

  if (!recordedUidsByRoot.has(rootCid)) {
    recordedUidsByRoot.set(rootCid, new Set())
  }
  recordedUidsByRoot.get(rootCid)!.add(cid)

  const vmEvents = (events[cid] ??= {})
  const eventHistory = (vmEvents[event] ??= [])

  // Record the event message sent by the emit
  eventHistory.push(args)
}

export const removeEventHistory = (vm: ComponentPublicInstance): void => {
  const rootCid = vm.$.root.uid
  const uids = recordedUidsByRoot.get(rootCid)
  if (!uids) return

  for (const uid of uids) {
    delete events[uid]
  }
  recordedUidsByRoot.delete(rootCid)
}
