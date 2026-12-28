import { NextRequest, NextResponse } from 'next/server';
import { readFile, readdir } from 'fs/promises';
import path from 'path';

/**
 * GET /api/daily-events/status?date=YYYYMMDD
 *
 * 返回指定日期（或最新日期）的抓取状态。
 * 用于前端判断当天数据是真实抓取(verified)、部分成功(partial)还是失败(failed)。
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    let dateParam = searchParams.get('date');

    // 与事件本体路由共用 data/events 目录约定（YYYY-MM-DD.json）
    const eventsDir = path.join(process.cwd(), 'data', 'events');

    // 日期归一化：兼容 YYYYMMDD 与 YYYY-MM-DD，返回值保持 YYYYMMDD 契约
    let isoDate: string | null = null;
    if (dateParam) {
      const compact = dateParam.replace(/-/g, '');
      if (!/^\d{8}$/.test(compact)) {
        return NextResponse.json(
          { error: 'date 格式错误，应为 YYYYMMDD 或 YYYY-MM-DD' },
          { status: 400 }
        );
      }
      isoDate = `${compact.slice(0, 4)}-${compact.slice(4, 6)}-${compact.slice(6, 8)}`;
      dateParam = compact;
    }

    // 未指定日期时取最新文件
    if (!isoDate) {
      let allFiles: string[] = [];
      try {
        allFiles = await readdir(eventsDir);
      } catch {
        allFiles = [];
      }
      const jsonFiles = allFiles
        .filter(f => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse();
      if (jsonFiles.length === 0) {
        return NextResponse.json({
          success: true,
          status: 'no_data',
          date: null,
          total: 0,
          last_updated: null,
          sources: {},
        });
      }
      isoDate = jsonFiles[0].replace('.json', '');
      dateParam = isoDate.replace(/-/g, '');
    }

    const filePath = path.join(eventsDir, `${isoDate}.json`);
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf-8');
    } catch {
      return NextResponse.json({
        success: true,
        status: 'failed',
        date: dateParam,
        total: 0,
        last_updated: null,
        sources: {},
        message: '该日期无抓取数据文件（可能尚未抓取或抓取失败）',
      });
    }

    const data = JSON.parse(raw) as {
      events?: unknown[];
      data_status?: string;
      last_updated?: string;
      updated_at?: string;
      source_status?: Record<string, { status?: string; error?: string }>;
    };

    const events = Array.isArray(data) ? data : (data.events || []);
    const sourceEntries = Object.values(data.source_status || {});
    const okSources = sourceEntries.filter(s => s?.status === 'success').length;
    // 优先按 data_status；历史文件若把部分成功误标 verified，按 source_status 如实校正
    const status =
      data.data_status === 'failed' || (sourceEntries.length > 0 && okSources === 0)
        ? 'failed'
        : data.data_status === 'partial' ||
            (sourceEntries.length > 0 && okSources < sourceEntries.length)
          ? 'partial'
          : 'verified';

    return NextResponse.json({
      success: true,
      status,
      date: dateParam,
      total: events.length,
      last_updated: data.last_updated || data.updated_at || null,
      sources: data.source_status || {},
    });
  } catch (error) {
    console.error('[Daily Events Status API] Error:', error);
    return NextResponse.json(
      { error: '获取抓取状态失败' },
      { status: 500 }
    );
  }
}
