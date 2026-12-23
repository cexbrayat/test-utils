import type { Component } from 'vue'

// Stubbing occurs when in vnode transformer we're swapping
// component vnode type due to stubbing either component
// or directive on component

// In order to be able to find components we need to track pairs
// stub --> original component

// Having this as global might feel unsafe at first point
// One can assume that sharing stub map across mounts might
// lead to false matches, however our vnode mappers produce
// new nodeTypes for each mount even if you're reusing same
// stub, so we do not need to pass these stubs for each mount
// operation. Custom stubs of built-ins, and stubs registered or
// returned by a `createStubs` plugin, are the exception: they
// are not copied, so their entry can outlive the mount
const stubs: WeakMap<Component, Component> = new WeakMap()

// Maps each copy of a component made to stub it, or to stub its directives, to
// the definition it was copied from. With `stubs: { Original: Replacement }`,
// rendering `Original` creates a copy of `Replacement`: `stubs` maps the copy to
// `Original` and `stubDefinitions` to `Replacement`, so searching either finds it
export const stubDefinitions = new WeakMap<Component, Component>()

export function registerStub({
  source,
  stub
}: {
  source: Component
  stub: Component
}) {
  stubs.set(stub, source)
}

export function getOriginalComponentFromStub(
  stub: Component
): Component | undefined {
  return stubs.get(stub)
}

// Components each stub registered by a `createStubs` plugin stands for. The
// plugin can return a copy of the stub: only its registration, made before or
// after returning, links the stub to the component
const pluginStubSources = new WeakMap<Component, WeakSet<Component>>()

export function registerPluginStub(registration: {
  source: Component
  stub: Component
}) {
  registerStub(registration)
  const { source, stub } = registration
  const sources = pluginStubSources.get(stub) ?? new WeakSet()
  pluginStubSources.set(stub, sources.add(source))
}

export function isPluginStubOf(stub: Component, source: Component): boolean {
  return !!pluginStubSources.get(stub)?.has(source)
}
