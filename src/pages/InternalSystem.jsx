import { ExportOutlined, ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons'
import { Button, Card, Flex, Space, Tag, Typography } from 'antd'
import { useState } from 'react'

const dq2HealthUrl = '/dq2/dq2mon.html'

export default function InternalSystem() {
  const [frameVersion, setFrameVersion] = useState(0)

  return (
    <Space className="dq2-health-page" direction="vertical" size="middle" style={{ width: '100%' }}>
      <Card size="small" className="dq2-health-toolbar">
        <Flex align="center" justify="space-between" gap="middle" wrap>
          <Space size="small" wrap>
            <Tag color="blue" icon={<SafetyCertificateOutlined />}>平台权限保护</Tag>
            <Tag color="cyan">浏览器直连 DQ2</Tag>
            <Typography.Text type="secondary">DQ2 帐密仅保留在当前浏览器分页面。</Typography.Text>
          </Space>
          <Space>
            <Button icon={<ReloadOutlined />} onClick={() => setFrameVersion((value) => value + 1)}>重新载入</Button>
            <Button type="primary" icon={<ExportOutlined />} onClick={() => window.open(dq2HealthUrl, '_blank', 'noopener,noreferrer')}>
              新窗口打开
            </Button>
          </Space>
        </Flex>
      </Card>

      <div className="internal-system-page">
        <iframe
          key={frameVersion}
          className="internal-system-frame"
          src={dq2HealthUrl}
          title="DQ2 行情健检"
          allow="clipboard-write"
        />
      </div>
    </Space>
  )
}
