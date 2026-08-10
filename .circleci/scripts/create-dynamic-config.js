const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const jsYaml = require('js-yaml')
const _ = require('lodash')

// FIX-5 (was BUG-5): 'HEAD~1' assumed master advances exactly one commit per
// merge. A merge-queue batch fast-forwards master over N commits at once, so it
// under-selected every project except the last PR's — merged code that never
// deploys, with nothing red anywhere.
//
// BASE_REVISION (CircleCI's pipeline.git.base_revision) is the branch's previous
// head, so it sees the whole push. It is documented as intermittently empty, so
// when unusable we widen to "build everything" rather than fall back to HEAD~1.
// On master the failure mode must be building too much, never too little:
// over-building costs credits, under-building strands a merge.
const branch = process.env.CIRCLE_BRANCH || ''
const isMaster = branch === 'master'

const refExists = (ref) => {
  try {
    execSync(`git cat-file -e ${ref}^{commit}`, { stdio: 'ignore' })
    return true
  } catch (e) {
    return false
  }
}

const baseRevision = (process.env.BASE_REVISION || '').trim()
const baseUsable = /^[0-9a-f]{7,40}$/.test(baseRevision) && refExists(baseRevision)

let since = null
if (!isMaster) {
  since = 'master...HEAD'
} else if (baseUsable) {
  since = `${baseRevision}..HEAD`
}

const buildEverything = since === null

const changedFiles = buildEverything ? '' : execSync(`git diff --name-only ${since}`).toString()
const changedFilesList = changedFiles.trim().split('\n').filter(Boolean)

console.log('CIRCLE_BRANCH :', branch)
console.log('BASE_REVISION :', baseRevision || '(unset)', baseUsable ? '' : '<- unusable')
console.log('since         :', since || '(none — building everything)')
console.log('changed files :', changedFilesList.join(', ') || '(none)')

const allPackages = JSON.parse(execSync('npx lerna ls --json --scope "@packages/*"').toString())
const allProjects = JSON.parse(execSync('npx lerna ls --json --scope "@projects/*"').toString())
const changedModules = buildEverything
  ? JSON.parse(execSync('npx lerna ls --json').toString())
  : JSON.parse(execSync(`npx lerna ls --since ${since} --json`).toString())
const changedModulesByName = _.keyBy(changedModules, 'name')

console.log('changed modules:', Object.keys(changedModulesByName).join(', ') || '(none)')

const allJobs = {}
const workflows = {
  version: 2,
  // This name is the required status check. It must never vary.
  'build-and-deploy': { jobs: [{ global_init: {} }] }
}

const handleChangedProject = ({ yamlData, prefix }) => {
  Object.keys(yamlData.jobs).forEach((job) => {
    allJobs[`${prefix}_${job}`] = { resource_class: 'small', ...yamlData.jobs[job] }
  })

  Object.keys(yamlData.workflows).forEach((workflow) => {
    workflows['build-and-deploy'].jobs.push(
      ...yamlData.workflows[workflow].jobs.map((job) => {
        if (_.isString(job)) {
          return { [`${prefix}_${job}`]: { requires: ['global_init'] } }
        }
        return Object.keys(job).reduce((acc, key) => {
          const jobRequires = job[key].requires
            ? job[key].requires.map((r) => `${prefix}_${r}`)
            : ['global_init']
          acc[`${prefix}_${key}`] = { ...job[key], requires: jobRequires }
          return acc
        }, {})
      })
    )
  })
}

const testPackage = (packageName) => ({
  executor: 'node_default',
  resource_class: 'small',
  working_directory: '~/circleci-build',
  steps: [{ run: `echo "lint + test ${packageName}"` }, { run: 'sleep 10' }]
})

allProjects.forEach((p) => {
  const prefix = p.name.split('/')[1]
  const yamlData = jsYaml.load(fs.readFileSync(path.join(p.location, '.circleci/config.yml')).toString())
  if (changedModulesByName[p.name]) {
    handleChangedProject({ yamlData, prefix })
  }
})

const testPackagesJobs = {}
allPackages.forEach((p) => {
  const prefix = p.name.split('/')[1]
  if (changedModulesByName[p.name]) {
    testPackagesJobs[prefix] = testPackage(p.name)
    workflows['build-and-deploy'].jobs.push({ [prefix]: { requires: ['global_init'] } })
  }
})

// FIX-4 (was BUG-4): packaging feeds deploys. Deploys run from master, and
// under a merge queue the queue branch *is* the tree that becomes master —
// so it has to package too, or there is no artifact at the SHA that lands.
// Named for the decision it drives rather than for the branch, since a queue
// branch is not master.
const producesDeployableArtifacts = isMaster || branch.startsWith('gh-readonly-queue/')

const PACKAGING_FILE_PATTERNS = [/(^|\/)package\.json$/, /^package-lock\.json$/, /(^|\/)\.circleci\//]
// buildEverything means we could not determine the diff — package everything too,
// for the same reason we build everything.
const hasPackagingChanges =
  buildEverything || changedFilesList.some((f) => PACKAGING_FILE_PATTERNS.some((re) => re.test(f)))

if (!producesDeployableArtifacts && !hasPackagingChanges) {
  workflows['build-and-deploy'].jobs = workflows['build-and-deploy'].jobs.map((job) => {
    if (_.isString(job)) return job
    const jobName = Object.keys(job)[0]
    if (jobName.endsWith('_package')) {
      return { [jobName]: { ...job[jobName], filters: { branches: { only: ['master', 'main'] } } } }
    }
    return job
  })
}

const finalYml = {
  version: '2.1',
  executors: { node_default: { docker: [{ image: 'cimg/node:22.11' }] } },
  jobs: {
    ...allJobs,
    global_init: jsYaml.load(fs.readFileSync('.circleci/global-init.yml').toString()),
    ...testPackagesJobs
  },
  workflows
}

fs.writeFileSync('.circleci/continue-config.yml', jsYaml.dump(finalYml))
console.log('\n--- generated jobs ---')
console.log(Object.keys(finalYml.jobs).join('\n'))
