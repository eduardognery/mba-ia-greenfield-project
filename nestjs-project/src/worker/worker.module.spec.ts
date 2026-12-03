import { getQueueToken } from '@nestjs/bullmq';
import { Test, type TestingModule } from '@nestjs/testing';
import { DataSource, EntityManager } from 'typeorm';
import {
  VideoProcessingEventsProcessor,
  VideoProcessingProcessor,
} from './video-processing.processor';
import { WorkerModule } from './worker.module';
import {
  VIDEO_PROCESSING_EVENTS_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from '../videos/processing/video-processing.events';
import { VideoProcessorService } from '../videos/processing/video-processor.service';
import { VideoProcessingStateService } from '../videos/processing/video-processing-state.service';

describe('WorkerModule', () => {
  let moduleRef: TestingModule;

  afterEach(async () => moduleRef?.close());

  it('should compile worker, persistence, storage, and both queue processors', async () => {
    moduleRef = await Test.createTestingModule({
      imports: [WorkerModule],
    })
      .overrideProvider(DataSource)
      .useValue({
        options: { type: 'postgres' },
        entityMetadatas: [],
        getRepository: jest.fn(),
        transaction: jest.fn(),
        createEntityManager: jest.fn(() => ({}) as EntityManager),
      })
      .overrideProvider(getQueueToken(VIDEO_PROCESSING_QUEUE))
      .useValue({ add: jest.fn() })
      .overrideProvider(getQueueToken(VIDEO_PROCESSING_EVENTS_QUEUE))
      .useValue({ add: jest.fn() })
      .compile();

    expect(moduleRef.get(VideoProcessingProcessor)).toBeInstanceOf(
      VideoProcessingProcessor,
    );
    expect(moduleRef.get(VideoProcessingEventsProcessor)).toBeInstanceOf(
      VideoProcessingEventsProcessor,
    );
    expect(moduleRef.get(VideoProcessorService)).toBeInstanceOf(
      VideoProcessorService,
    );
    expect(moduleRef.get(VideoProcessingStateService)).toBeInstanceOf(
      VideoProcessingStateService,
    );
  });
});
