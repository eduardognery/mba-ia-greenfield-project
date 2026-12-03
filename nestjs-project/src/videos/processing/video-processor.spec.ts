import { Test, type TestingModule } from '@nestjs/testing';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import workerConfig from '../../config/worker.config';
import { Video } from '../entities/video.entity';
import { VideoStatus } from '../entities/video-status.enum';
import { VideoStorageService } from '../storage/video-storage.service';
import { VideoProcessingStateService } from './video-processing-state.service';
import { VideoProcessorService } from './video-processor.service';

const execFileAsync = promisify(execFile);
const workerSettings = workerConfig();

describe('VideoProcessorService', () => {
  let moduleRef: TestingModule;
  let processor: VideoProcessorService;
  let storage: {
    downloadObjectToFile: jest.Mock;
    uploadFileAsObject: jest.Mock;
  };
  let state: {
    beginProcessing: jest.Mock;
    consumeCompleted: jest.Mock;
  };
  let fixtureDirectory: string;
  let fixturePath: string;
  let uploadedThumbnail: Buffer | undefined;

  beforeAll(async () => {
    fixtureDirectory = await mkdtemp(
      join(tmpdir(), 'streamtube-ffmpeg-fixture-'),
    );
    fixturePath = join(fixtureDirectory, 'sample.mp4');
    await execFileAsync(
      workerSettings.ffmpegPath,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=160x120:rate=10',
        '-t',
        '1',
        '-c:v',
        'mpeg4',
        '-pix_fmt',
        'yuv420p',
        fixturePath,
      ],
      { timeout: workerSettings.processingTimeoutMs },
    );
  });

  beforeEach(async () => {
    const video = Object.assign(new Video(), {
      id: 'video-1',
      status: VideoStatus.PROCESSING,
      original_object_key: 'private/video-1/original',
    });
    uploadedThumbnail = undefined;
    storage = {
      downloadObjectToFile: jest.fn(
        async (_key: string, destination: string) => {
          await copyFile(fixturePath, destination);
        },
      ),
      uploadFileAsObject: jest.fn(async (_key: string, source: string) => {
        uploadedThumbnail = await readFile(source);
      }),
    };
    state = {
      beginProcessing: jest.fn().mockResolvedValue(video),
      consumeCompleted: jest.fn().mockResolvedValue(undefined),
    };
    moduleRef = await Test.createTestingModule({
      providers: [
        VideoProcessorService,
        { provide: VideoStorageService, useValue: storage },
        { provide: VideoProcessingStateService, useValue: state },
        { provide: workerConfig.KEY, useValue: workerSettings },
      ],
    }).compile();
    processor = moduleRef.get(VideoProcessorService);
  });

  afterEach(async () => moduleRef.close());

  afterAll(async () => {
    await rm(fixtureDirectory, { recursive: true, force: true });
  });

  it('should use real ffprobe and ffmpeg and upload a representative thumbnail', async () => {
    const completed = await processor.process('video-1');

    expect(completed).toMatchObject({
      videoId: 'video-1',
      objectKey: 'private/video-1/original',
      width: 160,
      height: 120,
      format: 'mov',
      thumbnailObjectKey: 'private/video-1/thumbnail.jpg',
    });
    expect(completed?.durationSeconds).toBeGreaterThan(0);
    expect(storage.downloadObjectToFile).toHaveBeenCalledWith(
      'private/video-1/original',
      expect.stringContaining('source'),
    );
    expect(storage.uploadFileAsObject).toHaveBeenCalledWith(
      'private/video-1/thumbnail.jpg',
      expect.stringContaining('thumbnail.jpg'),
      'image/jpeg',
    );
    expect(uploadedThumbnail?.subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
  });

  it('should skip duplicate delivery when the video is no longer processable', async () => {
    state.beginProcessing.mockResolvedValueOnce(null);

    await expect(processor.process('video-1')).resolves.toBeNull();
    expect(storage.downloadObjectToFile).not.toHaveBeenCalled();
    expect(storage.uploadFileAsObject).not.toHaveBeenCalled();
  });
});
