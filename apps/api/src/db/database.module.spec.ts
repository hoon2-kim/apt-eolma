import { Logger } from '@nestjs/common';

import { createPool } from './database.module';

describe('createPool', () => {
    // 쉬고 있던 연결이 끊기면(DB 재시작 등) 풀이 error 이벤트를 낸다. 리스너가 없으면 Node가 예외로 던져 프로세스가 죽는다.
    it('풀의 error 이벤트를 받아 로그만 남기고 던지지 않는다', async () => {
        const logged = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
        const pool = createPool('postgres://x:x@127.0.0.1:1/x');

        try {
            expect(() => pool.emit('error', new Error('terminating connection'))).not.toThrow();
            expect(logged).toHaveBeenCalledTimes(1);
        } finally {
            logged.mockRestore();
            await pool.end();
        }
    });
});
