import { runBenchmark } from '../benchmarks/run.js';

runBenchmark({ suite: 'scale', databases: ['mongo'] }).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
