import { describe, expect, it } from '@effect/vitest'
import { projectName, projectNames } from '../src/ui/project-names.ts'

describe('project names', () => {
  it('leaves a folder whose name nobody shares as it is', () => {
    expect(projectName('/home/me/dev/notrecode')).toEqual({ name: 'notrecode', suffix: '' })
    const names = projectNames(['/home/me/dev/notrecode', '/home/me/dev/notes'])
    expect(names.get('/home/me/dev/notrecode')).toEqual({ name: 'notrecode', suffix: '' })
    expect(names.get('/home/me/dev/notes')).toEqual({ name: 'notes', suffix: '' })
  })

  // A Windows server names its folders with `\`: a row still reads the folder, never the whole path.
  it('names a Windows folder by its own name, telling namesakes apart the same way', () => {
    const names = projectNames(['C:\\Users\\me\\a\\project', 'C:\\Users\\me\\b\\project', 'D:\\notrecode'])
    expect(names.get('C:\\Users\\me\\a\\project')).toEqual({ name: 'project', suffix: 'a' })
    expect(names.get('D:\\notrecode')).toEqual({ name: 'notrecode', suffix: '' })
  })

  it('tells two namesakes apart by the parent folder that differs', () => {
    const names = projectNames(['/home/me/a/project', '/home/me/b/project'])
    expect(names.get('/home/me/a/project')).toEqual({ name: 'project', suffix: 'a' })
    expect(names.get('/home/me/b/project')).toEqual({ name: 'project', suffix: 'b' })
  })

  it('takes a second parent folder when the first one is shared', () => {
    const names = projectNames(['/home/me/src/x/project', '/home/me/work/x/project'])
    expect(names.get('/home/me/src/x/project')).toEqual({ name: 'project', suffix: 'src/x' })
    expect(names.get('/home/me/work/x/project')).toEqual({ name: 'project', suffix: 'work/x' })
  })

  it('grows only the namesakes: a folder nobody shares keeps its bare name', () => {
    const names = projectNames(['/home/me/a/project', '/home/me/b/project', '/home/me/dev/notrecode'])
    expect(names.get('/home/me/dev/notrecode')).toEqual({ name: 'notrecode', suffix: '' })
    expect(names.get('/home/me/a/project')?.suffix).toBe('a')
    expect(names.get('/home/me/b/project')?.suffix).toBe('b')
  })

  it('names a root or a bare path by what it has', () => {
    expect(projectName('/')).toEqual({ name: '/', suffix: '' })
    expect(projectName('~')).toEqual({ name: '~', suffix: '' })
  })
})
