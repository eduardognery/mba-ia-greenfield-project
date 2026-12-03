import { randomUUID } from 'node:crypto';
import { DataSource, Repository } from 'typeorm';
import { Channel } from '../../channels/entities/channel.entity';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video } from './video.entity';
import { VideoStatus } from './video-status.enum';
import { VideoProcessingOutbox } from './video-processing-outbox.entity';

const ALL_ENTITIES = [
  User,
  Channel,
  RefreshToken,
  VerificationToken,
  Video,
  VideoProcessingOutbox,
];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let userRepository: Repository<User>;
  let videoRepository: Repository<Video>;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    userRepository = dataSource.getRepository(User);
    videoRepository = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "video_processing_outbox"');
    await dataSource.query('DELETE FROM "videos"');
    await cleanAllTables(dataSource);
  });

  async function createOwner(): Promise<User> {
    return userRepository.save(
      userRepository.create({
        email: `video_${randomUUID()}@example.com`,
        password: 'hashed',
      }),
    );
  }

  function createVideo(owner_id: string): Video {
    return videoRepository.create({
      owner_id,
      status: VideoStatus.DRAFT,
      original_object_key: `private/${randomUUID()}/original`,
    });
  }

  it('should generate a unique UUID and audit timestamps', async () => {
    const owner = await createOwner();
    const saved = await videoRepository.save(createVideo(owner.id));

    expect(saved.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(saved.created_at).toBeInstanceOf(Date);
    expect(saved.updated_at).toBeInstanceOf(Date);
    expect(saved.processing_attempts).toBe(0);

    await expect(
      videoRepository.insert({ ...createVideo(owner.id), id: saved.id }),
    ).rejects.toThrow();
  });

  it('should reject a status outside the persisted enum', async () => {
    const owner = await createOwner();

    await expect(
      videoRepository.insert({
        ...createVideo(owner.id),
        status: 'invalid' as VideoStatus,
      }),
    ).rejects.toThrow();
  });

  it('should load the owning user through the relation', async () => {
    const owner = await createOwner();
    const saved = await videoRepository.save(createVideo(owner.id));

    const found = await videoRepository.findOne({
      where: { id: saved.id },
      relations: { owner: true },
    });

    expect(found?.owner.id).toBe(owner.id);
    expect(found?.owner.email).toBe(owner.email);
  });

  it('should reject an owner identifier without a user row', async () => {
    await expect(
      videoRepository.insert(createVideo(randomUUID())),
    ).rejects.toThrow();
  });

  it('should create the reconciliation and ownership indexes', async () => {
    const indexes = await dataSource.query<{ indexname: string }[]>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'videos'`,
    );

    expect(indexes.map(({ indexname }) => indexname)).toEqual(
      expect.arrayContaining([
        'IDX_videos_owner_id_created_at',
        'IDX_videos_status_updated_at',
      ]),
    );
  });
});
