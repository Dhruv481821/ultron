import { afterEach, describe, expect, it } from 'vitest';
import type { UltronApp } from '../src/app.js';
import { buildAuthedApp } from './helpers/auth.js';
import { loadConfig } from '../src/config.js';

function makeApp(): UltronApp {
  return buildAuthedApp(
    loadConfig({ ULTRON_DATABASE_PATH: ':memory:', ULTRON_LOG_LEVEL: 'fatal' })
  );
}

describe('POST /v1/tasks', () => {
  let ultron: UltronApp | undefined;

  afterEach(async () => {
    await ultron?.close();
  });

  it('creates a task with title and description', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'Write tests', description: 'Cover the happy path' }
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.title).toBe('Write tests');
    expect(body.description).toBe('Cover the happy path');
  });

  it('creates a task without optional description', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'No description task' }
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.title).toBe('No description task');
    expect(body.description).toBe('');
  });

  it('assigns pending as the default status', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'Status check' }
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().status).toBe('pending');
  });

  it('generates a non-empty id and ISO-8601 timestamps', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'Timestamps task' }
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(typeof body.id).toBe('string');
    expect(body.id.length).toBeGreaterThan(0);
    expect(() => new Date(body.createdAt).toISOString()).not.toThrow();
    expect(() => new Date(body.updatedAt).toISOString()).not.toThrow();
    expect(body.createdAt).toBe(body.updatedAt);
  });

  it('rejects an empty title with 400', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: '' }
    });

    expect(response.statusCode).toBe(400);
    const body = response.json();
    expect(body.error.code).toBe('validation_failed');
    expect(body.error.details).toBeInstanceOf(Array);
    expect(body.error.details.length).toBeGreaterThan(0);
    expect(body.error.details[0].field).toBe('title');
  });

  it('rejects a missing title with 400', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: {}
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_failed');
  });

  it('rejects a non-object body with 400', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: 'not an object'
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('GET /v1/tasks', () => {
  let ultron: UltronApp | undefined;

  afterEach(async () => {
    await ultron?.close();
  });

  it('returns an empty list when no tasks exist', async () => {
    ultron = makeApp();
    const response = await ultron.app.inject({ method: 'GET', url: '/v1/tasks' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ tasks: [] });
  });

  it('returns persisted tasks after creation', async () => {
    ultron = makeApp();
    await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'Persisted task' }
    });

    const response = await ultron.app.inject({ method: 'GET', url: '/v1/tasks' });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.tasks).toHaveLength(1);
    expect(body.tasks[0].title).toBe('Persisted task');
  });

  it('returns tasks newest-first', async () => {
    ultron = makeApp();
    await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'First task' }
    });
    await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'Second task' }
    });

    const response = await ultron.app.inject({ method: 'GET', url: '/v1/tasks' });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.tasks).toHaveLength(2);
    // Newest first: second task should appear before first task
    expect(body.tasks[0].title).toBe('Second task');
    expect(body.tasks[1].title).toBe('First task');
  });

  it('response shape contains expected Task fields', async () => {
    ultron = makeApp();
    await ultron.app.inject({
      method: 'POST',
      url: '/v1/tasks',
      payload: { title: 'Shape check', description: 'desc' }
    });

    const response = await ultron.app.inject({ method: 'GET', url: '/v1/tasks' });
    const task = response.json().tasks[0];

    expect(task).toHaveProperty('id');
    expect(task).toHaveProperty('title');
    expect(task).toHaveProperty('description');
    expect(task).toHaveProperty('status');
    expect(task).toHaveProperty('createdAt');
    expect(task).toHaveProperty('updatedAt');
  });
});
