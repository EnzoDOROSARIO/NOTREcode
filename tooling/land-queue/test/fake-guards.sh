# shellcheck shell=bash
# fake-guards.sh: sourced by the stubs that run the unit step. fake_guards <file>...: the scratch tree's own list of tree
# guards (plugins/project-checks/src/tree-guards.ts) names these files; with none it is an empty list.
fake_guards() {
  mkdir -p plugins/project-checks/src
  printf "export const treeGuardsIn = files => files.filter(file => ' %s '.includes(' ' + file + ' '))\n" "$*" >plugins/project-checks/src/tree-guards.ts
}
