const { execSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const jsYaml = require('js-yaml')
const _ = require('lodash')

// BUG-5 (Q5): 'HEAD~1' assumes master advances exactly one commit per merge.
// A merge-queue batch fast-forwards master over N commits at once, so this
// under-selects every project except the last PR's.
const since = process.env.CIRCLE_BRANCH !== 'master' ? 'master...HEAD' : 'HEAD~1'

const changedFiles = execSync(`git diff --name-only ${since}`).toString()
const changedFilesList = changedFiles.trim().split('\n').filter(Boolean)

console.log('CIRCLE_BRANCH :', process.env.CIRCLE_BRANCH)
console.log('since         :', since)
console.log('changed files :', changedFilesList.join(', ') || '(none)')

const allPackages = JSON.parse(execSync('npx lerna ls --json --scope "@packages/*"').toString())
const allProjects = JSON.parse(execSync('npx lerna ls --json --scope "@projects/*"').toString())
const changedModules = JSON.parse(execSync(`npx lerna ls --since ${since} --json`).toString())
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
const branch = process.env.CIRCLE_BRANCH || ''
const producesDeployableArtifacts = branch === 'master' || branch.startsWith('gh-readonly-queue/')

const PACKAGING_FILE_PATTERNS = [/(^|\/)package\.json$/, /^package-lock\.json$/, /(^|\/)\.circleci\//]
const hasPackagingChanges = changedFilesList.some((f) => PACKAGING_FILE_PATTERNS.some((re) => re.test(f)))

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
