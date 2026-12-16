/**
 * 조회 DB(읽기 전용 계정 연결)에 닿지 못할 때의 응답을 확인한다.
 *
 * 앱의 DATABASE_READONLY_URL만 일부러 쓸 수 없는 주소로 바꿔 띄운다. 대화·메시지 저장(DATABASE_URL)은 정상이라
 * "조회 DB만 죽은" 상황이 된다. 두 가지 장애를 흉내 낸다:
 *   - 닫힌 포트: 연결이 바로 거부된다(ECONNREFUSED)
 *   - 연결은 받지만 아무 응답도 하지 않는 TCP 서버: 제한 시간(connectionTimeoutMillis)이 없으면 요청이 끝나지 않는다
 *   - 연결·인증은 되었는데 SQL 실행부터 응답이 멈추는 DB: 실제 DB 앞의 프록시가 declare(실행)부터 전달을 멈춘다.
 *     쿼리 제한 시간(query_timeout)이 없으면 OS의 TCP 제한(수 분)까지 요청이 붙잡힌다
 */
import { type AddressInfo, type Server, type Socket, connect, createServer } from 'node:net';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Kysely } from 'kysely';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import type { Database } from '../src/db/schema';
import { LLM_CLIENT } from '../src/llm/llm.client';
import { ScriptedLlmClient, toolUse } from './fakes/scripted-llm.client';

const SQL = "select count(*) as n from apt_trade where sgg_name = '강남구'";

/** 아무 프로그램도 듣지 않는 포트를 하나 얻는다: 잠깐 열어 번호를 받고 바로 닫는다. */
async function closedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));

    return port;
}

/** 연결은 받아 두기만 하고 아무것도 보내지 않는 서버. 응답 없이 멈춘 DB를 흉내 낸다. */
async function silentServer(): Promise<{ server: Server; sockets: Socket[]; port: number }> {
    const sockets: Socket[] = [];
    const server = createServer((socket) => sockets.push(socket));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const { port } = server.address() as AddressInfo;

    return { server, sockets, port };
}

/**
 * 실제 테스트 DB(5435) 앞에 두는 프록시. 연결·인증·begin은 그대로 전달하고,
 * 클라이언트가 declare(SQL 실행)를 보내는 순간부터 양쪽 전달을 멈춘다(연결은 끊지 않는다).
 */
async function freezingProxy(): Promise<{ server: Server; sockets: Socket[]; port: number }> {
    const sockets: Socket[] = [];

    const server = createServer((client) => {
        const upstream = connect(5435, '127.0.0.1');
        sockets.push(client, upstream);
        let frozen = false;

        client.on('data', (chunk) => {
            if (chunk.includes('declare')) {
                frozen = true;
            }

            if (!frozen) {
                upstream.write(chunk);
            }
        });
        upstream.on('data', (chunk) => {
            if (!frozen) {
                client.write(chunk);
            }
        });
        client.on('error', () => undefined);
        upstream.on('error', () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    const { port } = server.address() as AddressInfo;

    return { server, sockets, port };
}

describe('조회 DB 장애', () => {
    let db: Kysely<Database>;
    const llm = new ScriptedLlmClient();
    const savedUrl = process.env.DATABASE_READONLY_URL;

    beforeAll(async () => {
        db = createDb(process.env.DATABASE_URL!);
        await migrateToLatest(db);
    });

    afterAll(async () => {
        process.env.DATABASE_READONLY_URL = savedUrl;
        await db.destroy();
    });

    async function startApp(readonlyPort: number): Promise<INestApplication> {
        process.env.DATABASE_READONLY_URL = `postgres://apt_reader:apt_reader@127.0.0.1:${readonlyPort}/apt_eolma_test`;

        const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
            .overrideProvider(LLM_CLIENT)
            .useValue(llm)
            .compile();

        const app = moduleRef.createNestApplication();
        await app.init();

        return app;
    }

    async function countMessages(): Promise<number> {
        const { count } = await db
            .selectFrom('message')
            .select((eb) => eb.fn.countAll<number>().as('count'))
            .executeTakeFirstOrThrow();

        return count;
    }

    /** 질문 하나를 보내고 503 응답·저장 안 됨·LLM 호출 1번(SQL 오류처럼 LLM에 돌려주지 않음)을 확인한다. */
    async function expectDbUnavailable(app: INestApplication): Promise<void> {
        const created = await request(app.getHttpServer()).post('/conversations').expect(201);
        const id = (created.body as { id: string }).id;

        llm.script(toolUse(SQL));
        const before = await countMessages();

        const res = await request(app.getHttpServer())
            .post(`/conversations/${id}/messages`)
            .send({ question: '강남구 거래 몇 건이야?' })
            .expect(503);

        expect(res.body).toEqual({ statusCode: 503, message: '데이터베이스를 사용할 수 없습니다' });
        expect(await countMessages()).toBe(before);
        expect(llm.requests).toHaveLength(1);
    }

    it('읽기 전용 DB 포트가 닫혀 있으면 503이고 메시지를 저장하지 않으며 LLM에 오류를 돌려주지 않는다', async () => {
        const app = await startApp(await closedPort());

        try {
            await expectDbUnavailable(app);
        } finally {
            await app.close();
        }
    });

    it('읽기 전용 DB가 연결만 받고 응답하지 않으면 제한 시간 안에 503을 준다', async () => {
        const silent = await silentServer();
        const app = await startApp(silent.port);
        const startedAt = Date.now();

        try {
            await expectDbUnavailable(app);
            expect(Date.now() - startedAt).toBeLessThan(10_000);
        } finally {
            await app.close();
            silent.sockets.forEach((socket) => socket.destroy());
            await new Promise((resolve) => silent.server.close(resolve));
        }
    }, 20_000);

    it('연결 뒤 SQL 실행에 DB가 응답하지 않으면 쿼리 제한 시간 안에 503을 준다', async () => {
        const proxy = await freezingProxy();
        const app = await startApp(proxy.port);
        const startedAt = Date.now();

        try {
            await expectDbUnavailable(app);
            expect(Date.now() - startedAt).toBeLessThan(15_000);
        } finally {
            await app.close();
            proxy.sockets.forEach((socket) => socket.destroy());
            await new Promise((resolve) => proxy.server.close(resolve));
        }
    }, 30_000);
});
