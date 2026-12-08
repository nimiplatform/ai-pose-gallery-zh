import { constants, cpSync, mkdirSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const renderer = path.join(root, 'dist-electron', 'renderer')
mkdirSync(renderer, { recursive: true })
for (const dir of ['data', 'thumbs', 'img']) {
  cpSync(path.join(root, dir), path.join(renderer, dir), {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  })
}
