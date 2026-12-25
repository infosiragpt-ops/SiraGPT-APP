import React from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import ImageGenerationEffect from '@/components/ImageGenerationEffect'

describe('ImageGenerationEffect', () => {
  it.each([
    ['1:1', '1 / 1', '400px', '250px'],
    ['2:3', '2 / 3', '267px', '167px'],
    ['3:2', '3 / 2', '600px', '375px'],
    ['3:4', '3 / 4', '300px', '188px'],
    ['4:3', '4 / 3', '533px', '333px'],
    ['9:16', '9 / 16', '225px', '141px'],
    ['16:9', '16 / 9', '711px', '444px'],
  ] as const)('sizes the loading frame for %s', (aspectRatio, cssRatio, desktopWidth, mobileWidth) => {
    render(<ImageGenerationEffect aspectRatio={aspectRatio} count={1} />)

    const frame = screen.getByTestId('image-generation-frame')
    expect(frame).toHaveStyle({ aspectRatio: cssRatio })
    expect(frame.parentElement!.style.getPropertyValue('--image-loader-width')).toBe(desktopWidth)
    expect(frame.parentElement!.style.getPropertyValue('--image-loader-width-mobile')).toBe(mobileWidth)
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
