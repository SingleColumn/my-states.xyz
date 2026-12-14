import { describe, expect, it } from 'vitest'
import { readOpeningTag, textStyleChoices } from './notesTextStyle'

describe('the Font choices', () => {
  it('keep the three older values and add the typefaces under stable names', () => {
    expect(textStyleChoices.font.map((choice) => choice.value)).toEqual([
      'sans', 'serif', 'typewriter', 'cormorant-garamond', 'anton', 'montserrat-extrabold',
      'editorial-serif', 'compact-sans', 'editorial-sans',
    ])
    expect(textStyleChoices.font.map((choice) => choice.label).slice(3)).toEqual(['Cormorant Garamond', 'Anton', 'Montserrat ExtraBold', 'Editorial Serif', 'Compact Sans', 'Editorial Sans'])
  })
})

describe('reading a font from a note', () => {
  it.each(['sans', 'serif', 'typewriter', 'cormorant-garamond', 'anton', 'montserrat-extrabold', 'editorial-serif', 'compact-sans', 'editorial-sans'])('reads %s', (font) => {
    expect(readOpeningTag(`<span data-font="${font}">`)).toEqual({ font, size: null, color: null })
  })

  it('reads a typeface together with a size and a colour', () => {
    expect(readOpeningTag('<span data-font="anton" data-size="large" data-color="red">'))
      .toEqual({ font: 'anton', size: 'large', color: 'red' })
  })

  it('leaves a name it does not know alone, so the words show plain and none are lost', () => {
    expect(readOpeningTag('<span data-font="comic-sans">')).toBeNull()
    expect(readOpeningTag('<span data-font="Anton">')).toBeNull()
    expect(readOpeningTag('<span data-font="anton" style="color:red">')).toBeNull()
  })
})
