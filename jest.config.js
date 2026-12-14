'use strict';
/** Jest runs the plain-JS sources through SWC so NestJS decorators work without a build step. */
module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/test'],
  testMatch: ['**/*.test.js'],
  transform: {
    '^.+\\.js$': ['@swc/jest', {
      jsc: { parser: { syntax: 'ecmascript', decorators: true }, transform: { legacyDecorator: true, decoratorMetadata: false }, target: 'es2021', keepClassNames: true },
      module: { type: 'commonjs' },
    }],
  },
  setupFiles: ['<rootDir>/test/setup-env.js'],
  testTimeout: 90000,
  maxWorkers: 1,
};
