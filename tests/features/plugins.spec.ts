import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest'
import type { ComponentPublicInstance } from 'vue'
import { h } from 'vue'
import type { VueWrapper } from '../../src'
import { config, flushPromises, mount } from '../../src'

declare module '../../src/vueWrapper' {
  interface VueWrapper {
    width(): number
    $el: Element
    myMethod(): void
    greet: (name: string) => string
  }
}

const textValue = `I'm the innerHTML`
const mountComponent = () => mount({ template: `<h1>${textValue}</h1>` })

describe('Plugin#install', () => {
  beforeEach(() => {
    config.plugins.VueWrapper.reset()
  })

  it('accepts options', () => {
    function PluginWithOptions(
      wrapper: VueWrapper<ComponentPublicInstance>,
      options: Record<string, string>
    ) {
      return {
        greet: (name: string) => {
          return `${options.msg}, ${name}`
        }
      }
    }
    config.plugins.VueWrapper.install(PluginWithOptions, { msg: 'Hello' })

    const wrapper = mountComponent()
    expect(wrapper.greet('Lachlan')).toBe('Hello, Lachlan')
  })

  it('extends wrappers with the return values from the install function', () => {
    const width = 230
    const plugin = () => ({ width })
    config.plugins.VueWrapper.install(plugin)
    const wrapper = mountComponent()
    expect(wrapper).toHaveProperty('width', width)
  })

  it('receives the wrapper inside the plugin setup', () => {
    const plugin = (wrapper: VueWrapper<ComponentPublicInstance>) => {
      return {
        $el: wrapper.element // simple aliases
      }
    }
    config.plugins.VueWrapper.install(plugin)
    const wrapper = mountComponent()
    expect(wrapper.$el.innerHTML).toEqual(textValue)
  })

  it('supports functions', () => {
    const myMethod = vi.fn()
    const plugin = () => ({ myMethod })
    config.plugins.VueWrapper.install(plugin)
    mountComponent().myMethod()
    expect(myMethod).toHaveBeenCalledTimes(1)
  })

  describe('error states', () => {
    beforeAll(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
    })

    afterAll(() => {
      // @ts-expect-error
      console.error.mockRestore()
    })

    const plugins = [
      () => false,
      () => true,
      () => [],
      true,
      false,
      'property',
      120
    ]

    it.each(plugins)(
      'Calling install with %p is handled gracefully',
      plugin => {
        config.plugins.VueWrapper.install(plugin as any)
        expect(() => mountComponent()).not.toThrow()
      }
    )
  })
})

describe('createStubs', () => {
  const Child1 = {
    name: 'child1',
    render: () => h('div', 'real child 1')
  }
  const Child2 = {
    name: 'child2',
    render: () => h('div', 'real child 2')
  }

  const Parent = {
    render: () => h('div', [h(Child1), h(Child1), h(Child2)])
  }

  const customCreateStub = vi.fn(({ name }) => h(`${name}-custom-stub`))
  beforeAll(() => {
    config.plugins.createStubs = customCreateStub
  })

  afterAll(() => {
    config.plugins.createStubs = undefined
  })

  beforeEach(() => {
    customCreateStub.mockClear()
  })

  it('should be called for every stub once', () => {
    const wrapper = mount(Parent, {
      shallow: true
    })

    expect(wrapper.html()).toBe(
      '<div>\n' +
        '  <child1-custom-stub></child1-custom-stub>\n' +
        '  <child1-custom-stub></child1-custom-stub>\n' +
        '  <child2-custom-stub></child2-custom-stub>\n' +
        '</div>'
    )

    expect(customCreateStub).toHaveBeenCalledTimes(2)
    expect(customCreateStub).toHaveBeenCalledWith({
      name: 'child1',
      component: Child1,
      registerStub: expect.any(Function)
    })
    expect(customCreateStub).toHaveBeenCalledWith({
      name: 'child2',
      component: Child2,
      registerStub: expect.any(Function)
    })
  })

  it.each([
    { when: 'before returning', late: false },
    { when: 'later', late: true }
  ])(
    'finds a component by the stub registered $when for a returned copy',
    async ({ late }) => {
      const RegisteredStub = {
        directives: { foo: {} },
        render: () => h('div', 'registered stub')
      }
      const createCopy = ({ component, registerStub }: any) => {
        const register = () =>
          registerStub({ source: component, stub: RegisteredStub })
        if (late) Promise.resolve().then(register)
        else register()
        return { ...RegisteredStub } as any
      }

      for (const vFoo of [false, true]) {
        customCreateStub.mockImplementationOnce(createCopy)
        const wrapper = mount(Parent, {
          global: { stubs: { child2: true, vFoo } }
        })
        await flushPromises()

        expect(wrapper.findAllComponents(RegisteredStub)).toHaveLength(1)
        expect(wrapper.findAllComponents(Child2)).toHaveLength(1)
      }
    }
  )

  it('keeps finding a component by its stub when the returned copy is reused', () => {
    const RegisteredStub = {
      directives: { foo: {} },
      render: () => h('div', 'registered stub')
    }
    const copy = { ...RegisteredStub } as any
    const reuseCopy = ({ component, registerStub }: any) => {
      registerStub({
        source: component,
        stub: component === Child1 ? RegisteredStub : copy
      })
      return copy
    }
    const mountStubbed = (child: string) => {
      customCreateStub.mockImplementationOnce(reuseCopy)
      return mount(Parent, { global: { stubs: { [child]: true, vFoo: true } } })
    }

    const wrapper = mountStubbed('child1')
    const otherWrapper = mountStubbed('child2')

    expect(wrapper.findAllComponents(RegisteredStub)).toHaveLength(2)
    expect(otherWrapper.findAllComponents(RegisteredStub)).toHaveLength(0)
  })

  it('does not find the returned stub by a stub registered for another component', () => {
    const Inner = { render: () => h('i') }
    const InnerStub = { render: () => h('span') }
    customCreateStub.mockImplementationOnce(({ registerStub }: any) => {
      registerStub({ source: Inner, stub: InnerStub })
      return { render: () => h('section', [h(InnerStub)]) } as any
    })
    const wrapper = mount(Parent, { global: { stubs: { child2: true } } })

    expect(
      wrapper.findAllComponents(InnerStub).map(found => found.html())
    ).toEqual(['<span></span>'])
  })

  it('finds a component by every stub registered for it', () => {
    const FirstStub = { render: () => h('div', 'first stub') }
    const SecondStub = { render: () => h('div', 'second stub') }
    customCreateStub.mockImplementationOnce(
      ({ component, registerStub }: any) => {
        registerStub({ source: component, stub: FirstStub })
        registerStub({ source: component, stub: SecondStub })
        return { ...SecondStub } as any
      }
    )
    const wrapper = mount(Parent, { global: { stubs: { child2: true } } })

    expect(wrapper.findAllComponents(FirstStub)).toHaveLength(1)
    expect(wrapper.findAllComponents(SecondStub)).toHaveLength(1)
  })

  it('should be called only for stubbed components', () => {
    const wrapper = mount(Parent, {
      global: {
        stubs: {
          child2: true
        }
      }
    })

    expect(wrapper.html()).toBe(
      '<div>\n' +
        '  <div>real child 1</div>\n' +
        '  <div>real child 1</div>\n' +
        '  <child2-custom-stub></child2-custom-stub>\n' +
        '</div>'
    )

    expect(customCreateStub).toHaveBeenCalledTimes(1)
    expect(customCreateStub).toHaveBeenCalledWith({
      name: 'child2',
      component: Child2,
      registerStub: expect.any(Function)
    })
  })

  it('should not be called for no stubs', () => {
    const wrapper = mount(Parent)

    expect(wrapper.html()).toBe(
      '<div>\n' +
        '  <div>real child 1</div>\n' +
        '  <div>real child 1</div>\n' +
        '  <div>real child 2</div>\n' +
        '</div>'
    )

    expect(customCreateStub).not.toHaveBeenCalled()
  })

  it('should not be called for manual stubs', () => {
    const wrapper = mount(Parent, {
      shallow: true,
      global: {
        stubs: {
          child2: () => h('div', 'Child 2 stub')
        }
      }
    })

    expect(wrapper.html()).toBe(
      '<div>\n' +
        '  <child1-custom-stub></child1-custom-stub>\n' +
        '  <child1-custom-stub></child1-custom-stub>\n' +
        '  <div>Child 2 stub</div>\n' +
        '</div>'
    )

    expect(customCreateStub).toHaveBeenCalledTimes(1)
    expect(customCreateStub).toHaveBeenCalledWith({
      name: 'child1',
      component: Child1,
      registerStub: expect.any(Function)
    })
  })
})
