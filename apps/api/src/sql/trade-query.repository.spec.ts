import { DatabaseError, type Pool } from 'pg';

import { QueryDbUnavailableError, TradeQueryRepository } from './trade-query.repository';

/** declare(SQL 실행) 단계에서 주어진 오류를 내는 가짜 풀. begin·rollback은 성공한다. */
function poolFailingWith(error: Error): Pool {
    const client = {
        query: (text: string) =>
            text.startsWith('declare') ? Promise.reject(error) : Promise.resolve({}),
        release: () => undefined,
    };

    return { connect: () => Promise.resolve(client) } as unknown as Pool;
}

function databaseError(code: string, message: string): DatabaseError {
    const error = new DatabaseError(message, 0, 'error');
    error.code = code;

    return error;
}

function socketError(code: string): Error {
    return Object.assign(new Error(`read ${code}`), { code });
}

describe('TradeQueryRepository 오류 분류', () => {
    // 연결이 끊겼거나 DB가 받을 수 없는 상태: SQL을 고쳐도 소용없어 503으로 끝낸다
    it.each([
        ['08006 연결 실패', databaseError('08006', 'connection failure')],
        [
            '57P01 관리자 종료',
            databaseError('57P01', 'terminating connection due to administrator command'),
        ],
        [
            '57P02 장애 종료',
            databaseError(
                '57P02',
                'terminating connection because of crash of another server process',
            ),
        ],
        ['57P03 시작 중', databaseError('57P03', 'the database system is starting up')],
        ['ECONNRESET', socketError('ECONNRESET')],
        ['연결 중간 종료', new Error('Connection terminated unexpectedly')],
        ['쿼리 제한 시간(query_timeout) 초과', new Error('Query read timeout')],
    ])('%s 은(는) QueryDbUnavailableError로 바꾼다', async (_name, error) => {
        const repo = new TradeQueryRepository(poolFailingWith(error));

        await expect(repo.run('select 1')).rejects.toBeInstanceOf(QueryDbUnavailableError);
    });

    // SQL·결과 문제: 오류 메시지를 LLM에 돌려줘 고치게 한다
    it.each([
        [
            '57014 statement_timeout',
            databaseError('57014', 'canceling statement due to statement timeout'),
        ],
        ['42703 없는 컬럼', databaseError('42703', 'column "x" does not exist')],
        ['결과 변환 오류', new Error('bigint 값이 number 범위를 넘습니다: 9007199254740993')],
    ])('%s 은(는) 그대로 던진다', async (_name, error) => {
        const repo = new TradeQueryRepository(poolFailingWith(error));

        await expect(repo.run('select 1')).rejects.toBe(error);
    });

    it('연결 장애면 멈춘 연결에 rollback을 보내지 않고 연결을 버린다', async () => {
        // query_timeout 뒤에도 멈춘 쿼리가 연결에 남아 있어, rollback을 보내면 그 뒤에 줄을 서서 같이 멈춘다
        const queries: string[] = [];
        const release = jest.fn();
        const client = {
            query: (text: string) => {
                queries.push(text);

                if (text.startsWith('declare')) {
                    return Promise.reject(new Error('Query read timeout'));
                }

                return Promise.resolve({});
            },
            release,
        };
        const pool = { connect: () => Promise.resolve(client) } as unknown as Pool;

        await expect(new TradeQueryRepository(pool).run('select 1')).rejects.toBeInstanceOf(
            QueryDbUnavailableError,
        );
        expect(queries).not.toContain('rollback');
        expect(release).toHaveBeenCalledWith(true);
    });

    describe('SQL 오류 뒤 연결 처리', () => {
        /** declare 단계 결과를 정할 수 있고, 보낸 쿼리와 release 인자를 기록하는 가짜 풀 */
        function recordingPool(onDeclare: () => Promise<unknown>) {
            const queries: string[] = [];
            const release = jest.fn();
            const client = {
                query: (text: string) => {
                    queries.push(text);

                    if (text.startsWith('declare')) {
                        return onDeclare();
                    }

                    // 컬럼명이 겹치는 결과(별칭 없는 식 두 개)
                    if (text.startsWith('fetch')) {
                        return Promise.resolve({
                            fields: [{ name: 'n' }, { name: 'n' }],
                            rows: [],
                        });
                    }

                    return Promise.resolve({});
                },
                release,
            };
            const pool = { connect: () => Promise.resolve(client) } as unknown as Pool;

            return { pool, queries, release };
        }

        // 연결은 멀쩡하므로 rollback 뒤 풀에 돌려줘 다시 쓴다. 버리면 SQL 오류마다 연결을 새로 맺는다
        it.each([
            [
                '57014 statement_timeout',
                databaseError('57014', 'canceling statement due to statement timeout'),
            ],
            ['42703 없는 컬럼', databaseError('42703', 'column "x" does not exist')],
            ['결과 변환 오류', new Error('bigint 값이 number 범위를 넘습니다: 9007199254740993')],
        ])(
            '%s 이면 rollback을 보내고 연결을 풀에 돌려준다(release(false))',
            async (_name, error) => {
                const { pool, queries, release } = recordingPool(() => Promise.reject(error));

                await expect(new TradeQueryRepository(pool).run('select 1')).rejects.toBe(error);
                expect(queries).toContain('rollback');
                expect(release).toHaveBeenCalledWith(false);
            },
        );

        it('결과 컬럼명이 겹치는 오류이면 rollback을 보내고 연결을 풀에 돌려준다(release(false))', async () => {
            const { pool, queries, release } = recordingPool(() => Promise.resolve({}));

            await expect(new TradeQueryRepository(pool).run('select 1, 1')).rejects.toThrow(
                '컬럼명이 겹칩니다',
            );
            expect(queries).toContain('rollback');
            expect(release).toHaveBeenCalledWith(false);
        });
    });
});
