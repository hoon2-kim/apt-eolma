import type { Kysely } from 'kysely';

import { ConversationRepository } from '../src/conversation/conversation.repository';
import { createDb } from '../src/db/database.module';
import { migrateToLatest } from '../src/db/migrate';
import type { Database } from '../src/db/schema';

const NO_USAGE = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
};

describe('대화 저장소', () => {
    let db: Kysely<Database>;
    let conversations: ConversationRepository;

    beforeAll(async () => {
        db = createDb(process.env.DATABASE_URL!);
        await migrateToLatest(db);

        conversations = new ConversationRepository(db);
    });

    afterAll(() => db.destroy());

    it('같은 대화에 턴을 동시에 저장해도 이력의 질문과 답변 짝이 맞는다', async () => {
        const id = await conversations.create();
        const numbers = Array.from({ length: 12 }, (_, i) => i + 1);

        await Promise.all(
            numbers.map((n) =>
                conversations.saveTurn(id, `질문-${n}`, {
                    answer: `답변-${n}`,
                    sql: null,
                    usage: NO_USAGE,
                }),
            ),
        );

        const turns = await conversations.recentTurns(id, 10);

        expect(turns).toHaveLength(10);
        for (const turn of turns) {
            expect(turn.answer).toBe(turn.question.replace('질문', '답변'));
        }
    });
});
