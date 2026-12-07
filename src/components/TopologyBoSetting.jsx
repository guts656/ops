import { Button, Input, Select, Space, Tag, Typography, message } from 'antd'
import { useRef, useState } from 'react'
import { parseBoSettingExport } from '../utils/boSettings'

export function BoSettingBadge({ binding }) {
  if (!binding) return null
  return <Tag color="geekblue">BO {binding.environment} · {binding.service} · {binding.version}</Tag>
}

export default function TopologyBoSetting({ value, onChange }) {
  const fileInput = useRef(null)
  const [environment, setEnvironment] = useState(value?.environment ?? '')
  const [options, setOptions] = useState([])
  const [selection, setSelection] = useState()
  const [reading, setReading] = useState(false)

  async function readExport(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setOptions([])
    setSelection(undefined)
    try {
      setReading(true)
      if (file.size > 20 * 1024 * 1024) throw new Error('BO 配置文件不能超过 20 MB')
      setOptions(parseBoSettingExport(await file.text()))
    } catch (error) {
      message.error(error instanceof SyntaxError ? 'BO 配置文件不是有效的 JSON' : error.message)
    } finally {
      setReading(false)
    }
  }

  function attach() {
    const entry = options.find((option) => option.value === selection)
    if (!entry || !environment.trim()) return
    onChange({ environment: environment.trim(), service: entry.service, version: entry.version })
  }

  return (
    <Space direction="vertical" size="small" style={{ width: '100%' }}>
      <Typography.Text strong>BO 配置</Typography.Text>
      {value && (
        <Space wrap>
          <BoSettingBadge binding={value} />
          <Button size="small" type="link" onClick={() => onChange(null)}>解除绑定</Button>
        </Space>
      )}
      <Input aria-label="BO 环境" placeholder="填写 BO 环境，如 office-stage" maxLength={80} value={environment} onChange={(event) => setEnvironment(event.target.value)} />
      <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={readExport} />
      <Button loading={reading} onClick={() => fileInput.current?.click()}>选择 BO 导出文件</Button>
      {options.length > 0 && (
        <Space.Compact block>
          <Select aria-label="BO 服务和版本" placeholder="选择服务和版本" showSearch optionFilterProp="label" value={selection} options={options} onChange={setSelection} style={{ flex: 1 }} />
          <Button disabled={!selection || !environment.trim()} onClick={attach}>绑定</Button>
        </Space.Compact>
      )}
    </Space>
  )
}
