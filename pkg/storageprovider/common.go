package storageprovider

import (
	"bytes"
	"context"
	"errors"
	"io"
	"time"
)

// BasicFileInfo 通用文件信息实现，供 S3 / WebDAV 等存储提供者共享
type BasicFileInfo struct {
	ModTimeVal time.Time
	PathVal    string
	NameVal    string
	SizeVal    int64
	IsDirVal   bool
}

func (f *BasicFileInfo) Path() string       { return f.PathVal }
func (f *BasicFileInfo) Name() string       { return f.NameVal }
func (f *BasicFileInfo) Size() int64        { return f.SizeVal }
func (f *BasicFileInfo) ModTime() time.Time { return f.ModTimeVal }
func (f *BasicFileInfo) IsDir() bool        { return f.IsDirVal }

// StreamReadableFile 通用流式可读文件实现（不把整个对象读入内存；Seek 时按偏移重新发起范围读取）
type StreamReadableFile struct {
	*BasicFileInfo
	ProviderName string
	Body         io.ReadCloser
	Reopen       func(offset int64) (io.ReadCloser, error)
	Offset       int64
}

func (f *StreamReadableFile) Read(p []byte) (int, error) {
	if f.Body == nil {
		return 0, io.EOF
	}
	n, err := f.Body.Read(p)
	f.Offset += int64(n)
	return n, err
}

func (f *StreamReadableFile) Seek(offset int64, whence int) (int64, error) {
	prefix := f.ProviderName
	if prefix == "" {
		prefix = "storage"
	}
	var next int64
	switch whence {
	case io.SeekStart:
		next = offset
	case io.SeekCurrent:
		next = f.Offset + offset
	case io.SeekEnd:
		next = f.SizeVal + offset
	default:
		return 0, errors.New(prefix + ": invalid whence")
	}
	if next < 0 {
		return 0, errors.New(prefix + ": negative seek position")
	}
	if next == f.Offset {
		return f.Offset, nil
	}
	if f.Body != nil {
		_ = f.Body.Close()
		f.Body = nil
	}
	if next >= f.SizeVal {
		f.Offset = next
		return next, nil
	}
	if f.Reopen == nil {
		return 0, errors.New(prefix + ": stream is not seekable")
	}
	rc, err := f.Reopen(next)
	if err != nil {
		return f.Offset, err
	}
	f.Body = rc
	f.Offset = next
	return next, nil
}

func (f *StreamReadableFile) Close() error {
	if f.Body != nil {
		err := f.Body.Close()
		f.Body = nil
		return err
	}
	return nil
}

// BufferedWritableFile 通用内存缓冲可写文件实现（Commit 时委托 StorageProvider.Save 上传）
type BufferedWritableFile struct {
	Buffer   *bytes.Buffer
	Provider StorageProvider
	FilePath string
}

func (f *BufferedWritableFile) Write(p []byte) (int, error) {
	return f.Buffer.Write(p)
}

func (f *BufferedWritableFile) Path() string {
	return f.FilePath
}

func (f *BufferedWritableFile) Close() error {
	return f.Commit(context.Background())
}

func (f *BufferedWritableFile) Commit(ctx context.Context) error {
	return f.Provider.Save(ctx, f.FilePath, f.Buffer)
}

func (f *BufferedWritableFile) Abort(ctx context.Context) error {
	f.Buffer.Reset()
	return nil
}
