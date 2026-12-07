import { runBenchmark } from '../benchmarks/run.js';

runBenchmark({ suite: 'measure', databases: ['mongo'] }).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
