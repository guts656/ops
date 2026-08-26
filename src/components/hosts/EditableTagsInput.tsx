import { Input, Select, Tag } from 'antd'
import type { SelectProps } from 'antd'
import { useRef, useState } from 'react'

interface Props {
  value?: string[]
  onChange?: (value: string[]) => void
  options: string[]
  placeholder?: string
}

function normalize(value: string) {
  return value.trim()
}

export default function EditableTagsInput({ value = [], onChange, options, placeholder = '输入标签后回车' }: Props) {
  const [editingTag, setEditingTag] = useState<string>()
  const [editingValue, setEditingValue] = useState('')
  const skipBlurSave = useRef(false)

  function update(next: string[]) {
    onChange?.(Array.from(new Set(next.map(normalize).filter(Boolean))))
  }

  function finishEdit(originalValue: string) {
    const nextValue = normalize(editingValue)
    const next = nextValue
      ? value.map((item) => (item === originalValue ? nextValue : item))
      : value.filter((item) => item !== originalValue)
    update(next)
    setEditingTag(undefined)
    setEditingValue('')
  }

  const tagRender: NonNullable<SelectProps<string[]>['tagRender']> = ({ label, value: tagValue, closable, onClose }) => {
    const text = String(tagValue)
    if (editingTag === text) {
      return (
        <Input
          size="small"
          autoFocus
          value={editingValue}
          style={{ width: Math.max(96, editingValue.length * 12), height: 24, marginInlineEnd: 4 }}
          onFocus={(event) => event.target.select()}
          onChange={(event) => setEditingValue(event.target.value)}
          onPressEnter={() => finishEdit(text)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              skipBlurSave.current = true
              setEditingTag(undefined)
              setEditingValue('')
            }
          }}
          onBlur={() => {
            if (skipBlurSave.current) {
              skipBlurSave.current = false
              return
            }
            finishEdit(text)
          }}
        />
      )
    }

    return (
      <Tag
        closable={closable}
        onClose={onClose}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          skipBlurSave.current = false
          setEditingTag(text)
          setEditingValue(text)
        }}
        style={{ cursor: 'text', marginInlineEnd: 4 }}
        title="点击编辑标签"
      >
        {label}
      </Tag>
    )
  }

  return (
    <Select
      mode="tags"
      value={value}
      options={options.map((item) => ({ label: item, value: item }))}
      placeholder={placeholder}
      style={{ width: '100%' }}
      tagRender={tagRender}
      onChange={(next) => update(next)}
    />
  )
}
