import React from 'react'
import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import ImageGenerationEffect, { imageFrame } from '@/components/ImageGenerationEffect'

describe('ImageGenerationEffect', () => {
  it.each([
    ['1:1', '1 / 1', '400px', '1'],
    ['2:3', '2 / 3', '267px', '0.6667'],
    ['3:2', '3 / 2', '600px', '1.5'],
    ['3:4', '3 / 4', '300px', '0.75'],
    ['4:3', '4 / 3', '533px', '1.3333'],
    ['9:16', '9 / 16', '225px', '0.5625'],
    ['16:9', '16 / 9', '711px', '1.7778'],
  ] as const)('sizes the loading frame for %s', (aspectRatio, cssRatio, desktopWidth, ratio) => {
    render(<ImageGenerationEffect aspectRatio={aspectRatio} count={1} />)

    const frame = screen.getByTestId('image-generation-frame')
    expect(frame).toHaveStyle({ aspectRatio: cssRatio })
    expect(frame.parentElement!.style.getPropertyValue('--image-loader-width')).toBe(desktopWidth)
    expect(frame.parentElement!.style.getPropertyValue('--image-loader-width-mobile')).toBe(`calc(min(27.5rem, 58svh) * ${ratio})`)
    expect(frame).toHaveTextContent(/^Creandoimagen 1 de 1$/)
  })

  it('takes the shape of the picture being edited and grows over it', () => {
    const { container } = render(<ImageGenerationEffect aspectRatio="820:410" sourceUrl="/zapatillas.png" />)
    const frame = screen.getByTestId('image-generation-frame')
    expect(frame).toHaveStyle({ aspectRatio: '820 / 410' })
    expect(frame.parentElement!.style.getPropertyValue('--image-loader-width')).toBe('800px')
    expect(frame).toHaveTextContent('Editando')
    expect(container.querySelector('figcaption')).toBeNull()
    expect(container.querySelector('img')).toHaveAttribute('src', '/zapatillas.png')
  })

  it('renders one minimal frame per requested image', () => {
    render(<ImageGenerationEffect aspectRatio="1:1" count={3} />)

    expect(screen.getAllByTestId('image-generation-frame')).toHaveLength(3)
  })

  it('puts the pictures of a set two in a row and a wide one in its own; a long set goes in rows of three, and of four', () => {
    const shown = (shape: { width: number; height: number }, count: number) => {
      const frame = imageFrame(shape, { count }) as Record<string, string>
      return [frame['--image-loader-width'], frame['--image-loader-width-mobile']]
    }
    const [tall, wide] = [{ width: 1080, height: 1350 }, { width: 1280, height: 720 }]
    expect(shown(tall, 4)).toEqual(['min(320px, calc(50% - 0.375rem))', 'calc(50% - 0.375rem)'])
    expect(shown(wide, 4)).toEqual(['711px', 'calc(min(27.5rem, 58svh) * 1.7778)'])
    expect(shown(tall, 9)).toEqual(['min(320px, calc(33.333% - 0.5rem))', 'calc(50% - 0.375rem)'])
    expect(shown(wide, 9)).toEqual(['min(711px, calc(50% - 0.375rem))', 'calc(50% - 0.375rem)'])
    expect(shown(tall, 20)).toEqual(['min(320px, calc(25% - 0.5625rem))', 'calc(33.333% - 0.5rem)'])
    expect(shown(wide, 20)).toEqual(['min(711px, calc(33.333% - 0.5rem))', 'calc(50% - 0.375rem)'])
  })

  it('puts each picture of a set in its place as soon as it is ready, over the one it changes meanwhile', () => {
    render(<ImageGenerationEffect count={12} formats={[
      { aspectRatio: '1:1', label: 'Aries', url: '/uploads/images/aries.png', sourceUrl: '/uploads/images/antes.png' },
      { aspectRatio: '1:1', label: 'Tauro', sourceUrl: '/uploads/images/tauro.png' },
    ]} />)
    const [ready, waiting] = screen.getAllByTestId('image-generation-frame')
    expect(ready.querySelectorAll('img')).toHaveLength(1)
    expect(screen.getByRole('img', { name: 'Aries' })).toHaveAttribute('src', '/uploads/images/aries.png')
    expect(ready).toHaveTextContent('')
    expect(waiting.querySelector('img')).toHaveAttribute('src', '/uploads/images/tauro.png')
    expect(waiting).toHaveTextContent('Editandoimagen 2 de 2')
    // A few are all in sight; of a long set, how many there are.
    expect(screen.queryByRole('status')).toBeNull()
    render(<ImageGenerationEffect formats={Array.from({ length: 12 }, (_, index) => ({ aspectRatio: '1:1', ...(index < 5 ? { url: `/${index}.png` } : {}) }))} />)
    expect(screen.getByRole('status')).toHaveTextContent('5 de 12 listas')
  })

  it('says how far it is and what is left, once for a whole set', () => {
    const wait = { startedAt: Date.now() - 20_000, expectedMs: 40_000 }
    const { unmount } = render(<ImageGenerationEffect aspectRatio="16:9" wait={wait} />)
    const frame = screen.getByTestId('image-generation-frame')
    expect(frame).toHaveTextContent('Creando45 % · faltan 20 s')
    expect(within(frame).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '45')
    unmount()

    render(<ImageGenerationEffect wait={wait} formats={[{ aspectRatio: '1:1', url: '/1.png' }, { aspectRatio: '1:1' }]} />)
    expect(screen.getAllByRole('progressbar')).toHaveLength(1)
    expect(screen.getAllByTestId('image-generation-frame')[1]).toHaveTextContent(/^Creandoimagen 2 de 2$/)
    expect(screen.getByRole('status').parentElement).toHaveTextContent('1 de 2 listas · 50 % · faltan 20 s')
  })

  it('never shows a picture bigger than it is', () => {
    const frame = imageFrame({ width: 96, height: 96 }, { widest: 96 }) as Record<string, string>
    expect(frame['--image-loader-width-mobile']).toBe('min(96px, calc(min(27.5rem, 58svh) * 1))')
    expect(frame['--image-loader-width']).toBe('96px')
  })

  it('shows every format of a request with its own shape, and its name below as the picture will have it', () => {
    const { container } = render(<ImageGenerationEffect
      aspectRatio="1080:1920"
      count={2}
      formats={[{ aspectRatio: '1080:1920', label: 'historia · 1080 × 1920' }, { aspectRatio: '1280:720', label: 'miniatura de YouTube · 1280 × 720' }]}
    />)
    const frames = screen.getAllByTestId('image-generation-frame')
    expect(frames.map((frame) => frame.style.aspectRatio)).toEqual(['1080 / 1920', '1280 / 720'])
    expect([...container.querySelectorAll('figcaption')].map((caption) => caption.textContent)).toEqual(['historia · 1080 × 1920', 'miniatura de YouTube · 1280 × 720'])
  })
})
